import RecruitmentDeleteConfirm from './RecruitmentDeleteConfirm'
import { clientChoice, clientSelectProps } from './ClientOption'
import { useRecruitmentRefresh } from '../hooks/useRecruitmentRefresh'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownOutlined, ArrowRightOutlined, ArrowUpOutlined, AuditOutlined, DeleteOutlined, FileAddOutlined,
  FileTextOutlined, GiftOutlined, GlobalOutlined, OrderedListOutlined, PlusOutlined, ReloadOutlined, RobotOutlined, SafetyCertificateOutlined, SaveOutlined, SendOutlined, UploadOutlined,
} from '@ant-design/icons'
import {
  Alert, Button, Card, Col, Collapse, Descriptions, Empty, Form, Input, InputNumber, List,
  Modal, Progress, Radio, Row, Select, Slider, Space, Spin, Switch, Tabs, Tag, Tooltip, Typography, message,
} from 'antd'
import { useAuthSession } from './AuthGate'
import RecruitmentWorkspaceLayout from './RecruitmentWorkspaceLayout'
import EntityAttachmentPanel from './EntityAttachmentPanel'
import HiringSourcePreview from './HiringSourcePreview'
import { useNavigate } from 'react-router-dom'
import { getClients } from '../services/payrollService'
import { getRecruitmentRequisitions, parseRecruitmentRequestDocument } from '../services/recruitmentService'
import { getEffectiveAttachmentConfigurations, uploadEntityAttachment } from '../services/attachmentService'
import { getMyWorkflowRequestsResult } from '../services/workflowService'
import {
  approveRecruitmentJobDescriptionDirectly, deleteRecruitmentJobDescription, getRecruitmentJobDescription, getRecruitmentJobDescriptions, getRecruitmentOrchestrationLookups,
  saveRecruitmentJobDescription, submitRecruitmentJobDescription,
} from '../services/recruitmentOrchestrationService'
import type { Client, RecruitmentRequisition, RecruitmentRequestDocumentParseResult, SaveRecruitmentRequisition, WorkflowRequestProgress } from '../types/payroll'
import { previewRecruitmentRequisition } from '../utils/recruitmentRequestDefaults'
import { requisitionOperationError, type RequisitionRequestFailure } from '../utils/requisitionOperationError'
import { embeddedJdAutosaveKey } from '../utils/embeddedJdAutosave'
import { jdFieldLengthIssues, jdTextLength, type JdTextField } from '../utils/jdFieldLength'
import type {
  RecruitmentJdBenefit, RecruitmentJdCertificationRequirement, RecruitmentJdLanguageRequirement,
  RecruitmentJdQualificationRequirement, RecruitmentJdResponsibility, RecruitmentJdSkillRequirement,
  RecruitmentJobDescriptionVersion, RecruitmentOrchestrationLookups,
} from '../types/recruitmentOrchestration'
import './RecruitmentOrchestration.css'
import './RecruitmentJobDescriptionManager.css'

type Props = {
  initialClientId?: number
  clientScopeManaged?: boolean
  initialRequisitionId?: number
  onSaved?: (description: RecruitmentJobDescriptionVersion) => void
  onApprovalChanged?: (description: RecruitmentJobDescriptionVersion) => void
  onNavigationStateChange?: (state: { dirty: boolean; busy: boolean }) => void
  onWeightChange?: (weight: number) => void
  embedded?: boolean
  historyOnly?: boolean
  onDeleted?: () => void
  requireSourceAttachment?: boolean
  draftRequest?: SaveRecruitmentRequisition
  initialDescription?: RecruitmentJobDescriptionVersion | null
  onDraftChange?: (description: RecruitmentJobDescriptionVersion) => void
  suspendAutoSave?: boolean
}

export type RecruitmentJobDescriptionManagerHandle = {
  saveDraftIfNeeded: () => Promise<boolean>
  getLastSaveFailure: () => RequisitionRequestFailure | null
  getCurrentDescription: () => RecruitmentJobDescriptionVersion | null
  getDraftDescription: () => RecruitmentJobDescriptionVersion | null
  hasDraftEdits: () => boolean
}

const emptyLookups: RecruitmentOrchestrationLookups = {
  lookupSources: [], attachmentConfigurations: [], attachmentFieldConfigurations: [], workflows: [], forms: [], positions: [], atsProfiles: [],
}
const localId = () => -Math.floor(Date.now() + Math.random() * 100000)
const editableStatuses = new Set(['Draft', 'Sent Back'])
const draftPart = (value: unknown) => JSON.stringify(value, (key, item) => ['id', 'jobDescriptionVersionId'].includes(key) ? undefined : item)
type EditorStep = 'role' | 'screening'
type EditorSection = 'role' | 'responsibilities' | 'skills' | 'qualifications' | 'additional'

const RecruitmentJobDescriptionManager = forwardRef<RecruitmentJobDescriptionManagerHandle, Props>(function RecruitmentJobDescriptionManager({ initialClientId = 0, clientScopeManaged = false, initialRequisitionId = 0, onSaved, onApprovalChanged, onNavigationStateChange, onWeightChange, embedded = false, historyOnly = false, onDeleted, requireSourceAttachment = false, draftRequest, initialDescription, onDraftChange, suspendAutoSave = false }, ref) {
  const session = useAuthSession()
  const navigate = useNavigate()
  const canDelete = Boolean(session?.user.permissions.includes('settings.manage'))
  const canDirectApprove = Boolean(session?.user.permissions.includes('settings.manage'))
  const [clients, setClients] = useState<Client[]>([])
  const [clientId, setClientId] = useState(initialClientId)
  const [requisitions, setRequisitions] = useState<RecruitmentRequisition[]>([])
  const [requisitionId, setRequisitionId] = useState(initialRequisitionId)
  const [versions, setVersions] = useState<RecruitmentJobDescriptionVersion[]>([])
  const [draft, setDraft] = useState<RecruitmentJobDescriptionVersion | null>(null)
  const [lookups, setLookups] = useState(emptyLookups)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [approvalMode, setApprovalMode] = useState<'workflow' | 'direct'>('workflow')
  const [workflowId, setWorkflowId] = useState<number>()
  const [approvalProgress, setApprovalProgress] = useState<WorkflowRequestProgress | null>(null)
  const [approvalProgressLoading, setApprovalProgressLoading] = useState(false)
  const [approvalProgressError, setApprovalProgressError] = useState('')
  const [approvalProgressRefreshKey, setApprovalProgressRefreshKey] = useState(0)
  const [editorStep, setEditorStep] = useState<EditorStep>('screening')
  const [editorSection, setEditorSection] = useState<EditorSection>('skills')
  const [additionalTab, setAdditionalTab] = useState('certifications')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const [sourceParsing, setSourceParsing] = useState(false)
  const [sourceReview, setSourceReview] = useState<{ fields: string[]; warnings: string[] } | null>(null)
  const [sourceUploadError, setSourceUploadError] = useState('')
  const [sourceUploadProgress, setSourceUploadProgress] = useState(0)
  const [sourceDocumentsOpen, setSourceDocumentsOpen] = useState(false)
  const [attachmentRefresh, setAttachmentRefresh] = useState(0)
  const draftBaseline = useRef('')
  const lastSaveFailure = useRef<RequisitionRequestFailure | null>(null)
  const requisitionsRef = useRef<RecruitmentRequisition[]>([])
  const scopeLoad = useRef(0)
  const versionLoad = useRef(0)
  const sourceLoad = useRef(0)
  const savedDescription = useRef<RecruitmentJobDescriptionVersion | null>(null)
  const embeddedAutoSaveTimer = useRef<number | null>(null)
  const embeddedAutoSaveAttempt = useRef('')
  const localSeed = useRef<RecruitmentJobDescriptionVersion | null>(null)
  const localRequest = draftRequest ? previewRecruitmentRequisition({ ...draftRequest, id: 0 }) : null
  const localSourceKey = draftRequest ? JSON.stringify(draftRequest) : ''

  useEffect(() => {
    if (!localRequest) return
    const next = blankDescription(localRequest)
    next.skills = normalizeSkillWeights(next.skills)
    const previous = localSeed.current
    localSeed.current = next
    if (!previous) {
      setDraftSnapshot(initialDescription && (!initialDescription.clientId || initialDescription.clientId === clientId)
        ? { ...initialDescription, requisitionId: 0, clientId } : next)
      return
    }
    setDraft(current => {
      if (!current) return next
      const updated = { ...current }
      for (const field of ['title', 'summary', 'rolePurpose', 'responsibilities', 'skills', 'qualifications', 'certifications', 'languages', 'benefits'] as const) {
        if (draftPart(current[field]) === draftPart(previous[field])) Object.assign(updated, { [field]: next[field] })
      }
      return descriptionSnapshot(updated) === descriptionSnapshot(current) ? current : updated
    })
  }, [localSourceKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (draft && localRequest) onDraftChange?.(draft) }, [draft]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (clientScopeManaged) return
    let active = true
    void getClients(true).then(rows => {
      if (!active) return
      setClients(rows)
      if (!clientId && rows.length === 1) setClientId(rows[0].id)
    })
    return () => { active = false }
  }, [clientScopeManaged, initialClientId])

  useEffect(() => {
    const sequence = ++scopeLoad.current
    ++versionLoad.current
    if (draftRequest) {
      if (clientId) void getRecruitmentOrchestrationLookups(clientId).then(rows => { if (sequence === scopeLoad.current) setLookups(rows) })
      return () => { ++scopeLoad.current; ++versionLoad.current }
    }
    if (!clientId) return
    setLoading(true)
    Promise.all([
      getRecruitmentRequisitions({ clientId }),
      historyOnly ? Promise.resolve(emptyLookups) : getRecruitmentOrchestrationLookups(clientId),
    ]).then(async ([requestRows, lookupRows]) => {
      if (sequence !== scopeLoad.current) return
      // Administrators also need access to saved JD history when the parent
      // request is pending/rejected; keep preparation read-only in those states.
      const eligibleRequests = requestRows.filter(row => canDelete || ['Draft', 'Sent Back', 'Approved'].includes(row.status))
      setRequisitions(eligibleRequests)
      requisitionsRef.current = eligibleRequests
      setLookups(lookupRows)
      const requestedId = requisitionId || initialRequisitionId
      const nextId = eligibleRequests.some(row => row.id === requestedId) ? requestedId : !historyOnly && eligibleRequests.length === 1 ? eligibleRequests[0].id : 0
      setRequisitionId(nextId)
      if (!nextId) { setVersions([]); setDraftSnapshot(null) }
      else await loadVersions(nextId, 0, eligibleRequests)
    }).catch(() => { if (sequence === scopeLoad.current) message.error('Unable to load this client’s hiring requests.') })
      .finally(() => { if (sequence === scopeLoad.current) setLoading(false) })
    return () => { ++scopeLoad.current; ++versionLoad.current }
  }, [clientId])

  useEffect(() => {
    return () => { ++sourceLoad.current }
  }, [])

  useEffect(() => {
    let cancelled = false
    setApprovalProgress(null)
    setApprovalProgressError('')
    const instanceId = draft?.workflowInstanceId
    if (!instanceId || draft?.status !== 'Pending Approval') { setApprovalProgressLoading(false); return }
    setApprovalProgressLoading(true)
    void getMyWorkflowRequestsResult(instanceId).then(async result => {
      if (cancelled) return
      if (!result.ok) {
        setApprovalProgressError(result.error || 'Unable to load approval progress.')
        return
      }
      const progress = result.data.find(row => row.instanceId === instanceId)
      if (!progress) {
        setApprovalProgressError('Approval progress is not available for this request.')
        return
      }
      setApprovalProgress(progress)
      if (progress.status !== 'Pending' && draft?.id && draft.requisitionId) await loadVersions(draft.requisitionId, draft.id)
    }).finally(() => {
      if (!cancelled) setApprovalProgressLoading(false)
    })
    return () => { cancelled = true }
  }, [draft?.workflowInstanceId, draft?.status, approvalProgressRefreshKey])

  const selectedRequisition = localRequest || requisitions.find(row => row.id === requisitionId)
  const requestReadOnly = !!selectedRequisition && !['Draft', 'Sent Back', 'Approved'].includes(selectedRequisition.status)
  const readOnly = requestReadOnly || (!!draft?.id && !editableStatuses.has(draft.status))
  const editingDisabled = readOnly || saving || sourceParsing || Boolean(deletingId)
  const hasUnsavedChanges = Boolean(sourceFile || (draft && !readOnly && (!draft.id || descriptionSnapshot(draft) !== draftBaseline.current)))
  const hasUserEdits = Boolean(sourceFile || (draft && !readOnly && descriptionSnapshot(draft) !== draftBaseline.current))
  const lastSaveNotice = lastSaveFailure.current ? requisitionOperationError('linked-jd', lastSaveFailure.current) : null
  const lengthIssues = draft ? jdFieldLengthIssues(draft) : []

  useImperativeHandle(ref, () => ({
    saveDraftIfNeeded: async () => {
      lastSaveFailure.current = null
      return hasUnsavedChanges ? await saveDraft() : true
    },
    getLastSaveFailure: () => lastSaveFailure.current,
    getCurrentDescription: () => savedDescription.current || draft,
    getDraftDescription: () => draft,
    hasDraftEdits: () => localSeed.current && draft ? draftPart(JSON.parse(descriptionSnapshot(draft))) !== draftPart(JSON.parse(descriptionSnapshot(localSeed.current))) : hasUserEdits,
  }))
  useEffect(() => {
    onNavigationStateChange?.({ dirty: hasUserEdits, busy: saving || sourceParsing })
  }, [hasUserEdits, saving, sourceParsing, onNavigationStateChange])
  useEffect(() => () => onNavigationStateChange?.({ dirty: false, busy: false }), [onNavigationStateChange])
  useEffect(() => { onWeightChange?.(draft ? skillWeightTotal(draft.skills) : 0) }, [draft?.skills, onWeightChange])
  useEffect(() => {
    if (!hasUserEdits && !saving && !sourceParsing) return
    const confirmLeave = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', confirmLeave)
    return () => window.removeEventListener('beforeunload', confirmLeave)
  }, [hasUserEdits, saving, sourceParsing])
  useEffect(() => {
    if (embeddedAutoSaveTimer.current) window.clearTimeout(embeddedAutoSaveTimer.current)
    if (suspendAutoSave || draftRequest || historyOnly || deletingId || !embedded || !draft || readOnly || saving || sourceParsing || sourceUploadError || !hasUnsavedChanges || validateDescription(draft)) return
    const attemptKey = embeddedJdAutosaveKey(descriptionSnapshot(draft), draftBaseline.current, sourceFile, embeddedAutoSaveAttempt.current)
    if (!attemptKey) return
    embeddedAutoSaveTimer.current = window.setTimeout(() => {
      embeddedAutoSaveTimer.current = null
      embeddedAutoSaveAttempt.current = attemptKey
      void saveDraft(true)
    }, 1200)
    return () => {
      if (embeddedAutoSaveTimer.current) window.clearTimeout(embeddedAutoSaveTimer.current)
    }
  }, [suspendAutoSave, Boolean(draftRequest), embedded, historyOnly, deletingId, draft, readOnly, saving, sourceParsing, sourceFile, sourceUploadError, hasUnsavedChanges])
  const approvalWorkflows = useMemo(() => {
    const active = lookups.workflows.filter(row => row.isActive && (!row.clientId || row.clientId === clientId))
    return active.filter(row => row.resourceType === 'RecruitmentJobDescription')
  }, [lookups.workflows, clientId])
  const candidateProofOptions = useMemo(() => {
    const scope = draft?.clientId || clientId
    const now = Date.now()
    const effective = lookups.attachmentConfigurations
      .filter(row => row.isActive && (row.clientId === 0 || row.clientId === scope)
        && row.moduleCode?.toUpperCase() === 'RECRUITMENT'
        && ['CANDIDATE_APPLICATION', 'PUBLIC_CANDIDATE_APPLICATION', 'PRE_ONBOARDING'].includes(row.formCode?.toUpperCase())
        && (!row.effectiveFromUtc || new Date(row.effectiveFromUtc).getTime() <= now)
        && (!row.effectiveUntilUtc || new Date(row.effectiveUntilUtc).getTime() >= now))
      .sort((left, right) => Number(right.clientId === scope) - Number(left.clientId === scope) || left.fieldLabel.localeCompare(right.fieldLabel))
    const resolved = new Map<string, typeof effective[number]>()
    for (const row of effective) {
      const key = `${row.moduleCode}|${row.formCode}|${row.fieldKey}`.toUpperCase()
      if (!resolved.has(key)) resolved.set(key, row)
    }
    return [...resolved.values()].map(row => ({
      value: row.id,
      label: `${row.fieldLabel || row.attributeName} (${row.attributeCode})${row.requiresVerification ? ' - HR verification' : ''}`,
      metadata: [row.requiresDocumentNumber && 'number', row.requiresIssueDate && 'issue date', row.requiresExpiryDate && 'expiry date'].filter(Boolean).join(', '),
    }))
  }, [lookups.attachmentConfigurations, draft?.clientId, clientId])

  function setDraftSnapshot(value: RecruitmentJobDescriptionVersion | null) {
    const prepared = value && editableStatuses.has(value.status) ? embedded ? { ...value, skills: normalizeSkillWeights(value.skills) } : applyEditableJdDefaults(value) : value
    savedDescription.current = prepared
    draftBaseline.current = prepared ? descriptionSnapshot(prepared) : ''
    lastSaveFailure.current = null
    setDraft(prepared)
  }

  function clearSourceDraft() {
    ++sourceLoad.current
    setSourceFile(null)
    setSourceReview(null)
    setSourceUploadError('')
    setSourceUploadProgress(0)
    setSourceParsing(false)
  }

  function withDraftGuard(action: () => void) {
    if (saving || sourceParsing || deletingId) return
    const proceed = () => { clearSourceDraft(); action() }
    if (hasUserEdits) {
      Modal.confirm({ title: 'Leave these JD edits?', content: 'Unsaved edits and the selected source document will be discarded. Your saved versions are unchanged.', okText: 'Discard edits', cancelText: 'Keep editing', onOk: proceed })
    } else proceed()
  }

  function selectRequisition(value: number) {
    withDraftGuard(() => {
      setRequisitionId(value)
      setDraftSnapshot(null)
      setVersions([])
      selectStep('role')
      void loadVersions(value)
    })
  }

  function selectClient(value: number) {
    withDraftGuard(() => {
      ++scopeLoad.current
      ++versionLoad.current
      setClientId(value)
      setRequisitionId(0)
      setRequisitions([])
      requisitionsRef.current = []
      setDraftSnapshot(null)
      setVersions([])
      selectStep('role')
    })
  }

  useRecruitmentRefresh(clientId, async stillSafe => {
    const [requestRows, lookupRows, versionRows] = await Promise.all([
      getRecruitmentRequisitions({ clientId }),
      historyOnly ? Promise.resolve(emptyLookups) : getRecruitmentOrchestrationLookups(clientId),
      requisitionId ? getRecruitmentJobDescriptions(requisitionId) : Promise.resolve([]),
    ])
    const full = !historyOnly && draft?.id && versionRows.some(row => row.id === draft.id) ? await getRecruitmentJobDescription(draft.id) : null
    if (!stillSafe()) return false
    const eligible = requestRows.filter(row => canDelete || ['Draft', 'Sent Back', 'Approved'].includes(row.status))
    setRequisitions(eligible); requisitionsRef.current = eligible; setLookups(lookupRows); setVersions(versionRows)
    if (historyOnly) setDraftSnapshot(null)
    else if (full) setDraftSnapshot(full)
    setAttachmentRefresh(value => value + 1)
  }, !draftRequest && !hasUnsavedChanges && !saving && !sourceParsing && !approvalOpen)

  async function loadVersions(requestId: number, preferredId = 0, requestRows = requisitionsRef.current, createDraft = true) {
    const sequence = ++versionLoad.current
    setLoading(true)
    try {
      const rows = await getRecruitmentJobDescriptions(requestId)
      if (sequence !== versionLoad.current) return
      if (historyOnly) {
        setVersions(rows)
        setDraftSnapshot(null)
        return
      }
      const preferred = rows.find(row => row.id === preferredId)
        ?? rows.find(row => editableStatuses.has(row.status))
        ?? rows[0]
      const full = preferred ? await getRecruitmentJobDescription(preferred.id) : null
      if (sequence !== versionLoad.current) return
      setVersions(rows)
      const request = requestRows.find(row => row.id === requestId)
      const pending = initialDescription?.requisitionId === requestId && editableStatuses.has(initialDescription.status) ? initialDescription : null
      const restored = pending ? { ...pending, id: pending.id || (editableStatuses.has(full?.status || '') ? full?.id || 0 : 0), versionNumber: full?.versionNumber || pending.versionNumber } : null
      setDraftSnapshot(restored ?? full ?? preferred ?? (request && createDraft ? blankDescription(request) : null))
      if (restored) draftBaseline.current = full ? descriptionSnapshot(full) : ''
    } catch {
      if (sequence === versionLoad.current) message.error('Unable to load the JD. Please try again.')
    } finally {
      if (sequence === versionLoad.current) setLoading(false)
    }
  }

  function chooseVersion(id: number) {
    if (!id || id === draft?.id) return
    withDraftGuard(() => { setHistoryOpen(false); void loadVersions(requisitionId, id) })
  }

  async function deleteVersion(id: number) {
    if (saving || sourceParsing || deletingId) return
    if (embeddedAutoSaveTimer.current) window.clearTimeout(embeddedAutoSaveTimer.current)
    setDeletingId(id)
    setDeleteError('')
    try {
      const response = await deleteRecruitmentJobDescription(id)
      if (!response.ok) {
        setDeleteError(response.error || 'The JD version could not be deleted.')
        throw new Error(response.error || 'The JD version could not be deleted.')
      }
      if (draft?.id === id) {
        clearSourceDraft()
        setDraftSnapshot(null)
        await loadVersions(requisitionId, 0, requisitionsRef.current, false)
      } else {
        // Deleting another version must preserve the editor's current unsaved edits.
        setVersions(await getRecruitmentJobDescriptions(requisitionId))
      }
      onDeleted?.()
    } finally { setDeletingId(null) }
  }

  function startRevision() {
    if (requestReadOnly) return message.warning('This hiring request is read-only. Existing JD versions can still be reviewed or deleted by an administrator.')
    if (!selectedRequisition) return message.warning('Select a requisition first.')
    withDraftGuard(() => {
      setDraftSnapshot(draft?.id ? cloneDescription(draft) : blankDescription(selectedRequisition))
      selectStep('role')
    })
  }

  function patch(value: Partial<RecruitmentJobDescriptionVersion>) {
    setDraft(current => current ? { ...current, ...value } : current)
  }

  function updateSkillNames(names: string[], isRequired: boolean) {
    if (!draft) return
    const cleaned = names.map(name => name.trim()).filter(Boolean).filter((name, index, all) => all.findIndex(value => value.toLowerCase() === name.toLowerCase()) === index)
    const currentGroup = draft.skills.filter(row => row.isRequired === isRequired)
    const otherGroup = draft.skills.filter(row => row.isRequired !== isRequired)
    const nextGroup = cleaned.map((name, index) => {
      const existing = currentGroup.find(row => row.skillName.trim().toLowerCase() === name.toLowerCase())
      return existing ? { ...existing, skillName: name, displayOrder: index + 1 } : { ...skill(name, isRequired), displayOrder: index + 1 }
    })
    const next = isRequired ? [...nextGroup, ...otherGroup] : [...otherGroup, ...nextGroup]
    patch({ skills: next.length !== draft.skills.length ? distributeSkillWeights(next) : normalizeSkillWeights(next) })
  }

  function selectSection(key: string) {
    const section = key as EditorSection
    setEditorSection(section)
    setEditorStep(section === 'role' || section === 'responsibilities' ? 'role' : 'screening')
  }

  function selectStep(key: string) {
    const step = key as EditorStep
    setEditorStep(step)
    setEditorSection(step === 'role' ? 'role' : 'skills')
  }

  function screenResumes() {
    if (!draft || draft.status !== 'Approved' || !selectedRequisition?.openPositionId) return
    const query = new URLSearchParams({
      clientId: String(clientId), positionId: String(selectedRequisition.openPositionId),
      requisitionId: String(requisitionId),
    })
    navigate(`/recruitment/applications?${query}`)
  }

  function openSourceDocument() {
    if (selectedRequisition) setSourceDocumentsOpen(true)
    else withDraftGuard(() => navigate(`/recruitment/requisitions?new=1${clientId ? `&clientId=${clientId}` : ''}`))
  }

  async function parseSourceFile(file: File, suggest = false) {
    if (!draft || !selectedRequisition || editingDisabled) return
    if (!/\.(pdf|docx|txt)$/i.test(file.name)) return void message.error('Choose a PDF, DOCX or text document.')
    if (file.size > 10 * 1024 * 1024) return void message.error('Choose a document of 10 MB or smaller.')
    const sequence = ++sourceLoad.current
    setSourceFile(file)
    setSourceReview(null)
    setSourceUploadError('')
    setSourceUploadProgress(0)
    if (!suggest) return
    setSourceParsing(true)
    try {
      const response = await parseRecruitmentRequestDocument(file, selectedRequisition.clientId)
      if (sequence !== sourceLoad.current) return
      if (!response.ok || !response.data) {
        setSourceReview({ fields: [], warnings: [response.error || 'Automatic reading is unavailable. Complete the JD manually; the selected document will attach when you save.'] })
        return
      }
      const result = response.data
      const certificationProofOptions = candidateProofOptions.filter(row => /certif|credential/i.test(row.label))
      const suggestions = descriptionSuggestions(selectedRequisition, result, certificationProofOptions.length === 1 ? certificationProofOptions[0].value : undefined)
      setDraft(current => current ? mergeDescriptionSuggestions(current, suggestions.values) : current)
      setSourceReview({ fields: suggestions.fields, warnings: result.warnings })
      if (suggestions.fields.length) message.success(`${suggestions.fields.length} JD sections prefilled. Review them before saving.`)
    } catch (cause) {
      if (sequence === sourceLoad.current) setSourceReview({ fields: [], warnings: [cause instanceof Error ? cause.message : 'The document could not be read automatically. You can complete the JD manually.'] })
    } finally {
      if (sequence === sourceLoad.current) setSourceParsing(false)
    }
  }

  async function storeSourceDocument() {
    if (!sourceFile || !selectedRequisition) return true
    setSourceUploadError('')
    try {
      const configurations = await getEffectiveAttachmentConfigurations(selectedRequisition.clientId, 'RECRUITMENT', 'HIRING_REQUEST')
      const configuration = configurations.find(row => row.attributeCode === 'RECRUITMENT_REQUEST_SOURCE')
      if (!configuration) throw new Error('The hiring-source attachment field is not configured for this client.')
      const result = await uploadEntityAttachment(configuration.id, 'RECRUITMENT_REQUISITION', selectedRequisition.id, sourceFile, {}, setSourceUploadProgress)
      if (!result.ok) throw new Error(result.error || 'The source document could not be attached.')
      setSourceFile(null)
      setSourceUploadProgress(0)
      setAttachmentRefresh(value => value + 1)
      return true
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : 'Attachment upload failed.'
      setSourceUploadError(`JD saved. Source document is still pending: ${reason}`)
      return false
    }
  }

  async function retrySourceUpload() {
    if (!draft?.id || !sourceUploadError || saving) return
    setSaving(true)
    try { await storeSourceDocument() } finally { setSaving(false) }
  }

  async function saveDraft(silent = false): Promise<boolean> {
    lastSaveFailure.current = null
    if (!draft || editingDisabled) {
      lastSaveFailure.current = { error: 'The linked JD is unavailable, read-only or still processing.', requestSent: false }
      return false
    }
    if (!draft.requisitionId) return false
    const error = validateDescription(draft)
    if (error) {
      lastSaveFailure.current = { error, requestSent: false }
      if (silent) return false
      const lengthIssue = jdFieldLengthIssues(draft)[0]
      if (lengthIssue) reviewLengthIssue(lengthIssue)
      else selectSection(!draft.title.trim() ? 'role' : 'skills')
      message.warning(error)
      return false
    }
    setSaving(true)
    try {
      const payload = normalizeDescription(draft)
      const response = await saveRecruitmentJobDescription(payload)
      if (!response.ok || !response.data) {
        const failure = response as { error: string; status: number; requestId?: string }
        lastSaveFailure.current = { error: failure.error || 'The linked JD could not be saved.', status: failure.status, requestId: failure.requestId }
        return false
      }
      setDraftSnapshot(response.data)
      onSaved?.(response.data)
      const sourceAttached = await storeSourceDocument()
      if (!sourceAttached && requireSourceAttachment) {
        lastSaveFailure.current = { error: 'The JD is saved, but its source attachment is still pending. Retry the source upload before continuing.', requestSent: true }
        return false
      }
      if (!silent) await loadVersions(response.data.requisitionId, response.data.id)
      return true
    } catch (cause) {
      lastSaveFailure.current = { error: cause instanceof Error ? cause.message : 'The linked JD operation could not finish.' }
      return false
    } finally { setSaving(false) }
  }

  function reviewLengthIssue(issue: ReturnType<typeof jdFieldLengthIssues>[number]) {
    if (issue.section === 'additional') setAdditionalTab(issue.field === 'certificationName' ? 'certifications' : ['languageName', 'proficiency'].includes(issue.field) ? 'languages' : 'benefits')
    selectSection(issue.section)
  }

  function openApprovalDialog() {
    setApprovalMode(approvalWorkflows.length ? 'workflow' : canDirectApprove ? 'direct' : 'workflow')
    setApprovalOpen(true)
  }

  async function completeApprovalRoute() {
    if (!draft?.id || readOnly || (approvalMode === 'workflow' && !workflowId)) return
    setSaving(true)
    const response = approvalMode === 'direct'
      ? await approveRecruitmentJobDescriptionDirectly(draft.id)
      : await submitRecruitmentJobDescription(draft.id, workflowId!)
    setSaving(false)
    if (!response.ok || !response.data) return
    setApprovalOpen(false)
    setWorkflowId(undefined)
    await loadVersions(draft.requisitionId, draft.id)
    onApprovalChanged?.(response.data)
  }

  const versionHistory = <>
    {deleteError && <Alert type="error" showIcon message="JD could not be deleted" description={deleteError} />}
    <List dataSource={versions} locale={{ emptyText: 'No saved versions yet.' }} renderItem={row => <List.Item className={draft?.id === row.id ? 'active' : ''} onClick={historyOnly || deletingId ? undefined : () => void chooseVersion(row.id)} actions={canDelete ? [<RecruitmentDeleteConfirm kind="job-descriptions" recordId={row.id} reference={`JD version ${row.versionNumber}`} key="delete" title="Delete this JD version?" description="Delete linked postings first. ATS-scored versions are retained for audit." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => deleteVersion(row.id)} onCancel={event => event?.stopPropagation()}><Button data-testid={`delete-jd-${row.id}`} loading={deletingId === row.id} disabled={saving || sourceParsing || Boolean(deletingId)} aria-label="Delete job description" danger size="small" icon={<DeleteOutlined />} onClick={event => event.stopPropagation()} /></RecruitmentDeleteConfirm>] : []}>
            <List.Item.Meta title={<Space><span>Version {row.versionNumber}</span><StatusTag status={row.status} /></Space>} description={row.title || 'Untitled job description'} />
          </List.Item>} />
  </>

  if (historyOnly) return <Spin spinning={loading}>
    <p>Delete the linked JD versions here, then retry deleting the hiring request. Versions linked to jobs or ATS scoring history cannot be deleted.</p>
    {!loading && !selectedRequisition ? <Alert type="warning" showIcon message="This hiring request could not be loaded in your client scope." /> : versionHistory}
  </Spin>

  return <section className={`orchestration-shell jd-manager${embedded ? ' is-embedded' : ''}`}>
    {!embedded && <div className="orchestration-toolbar">
      <div>
        <span className="orchestration-kicker">Demand to approved role profile</span>
        <h2 className="orchestration-title">Job Description Workspace</h2>
        <p className="orchestration-subtitle">Review the role, set the skills, then screen resumes against the approved JD.</p>
      </div>
      <Space wrap className="jd-scope-controls">
        {!clientScopeManaged && <Select aria-label="Client" value={clientId || undefined} placeholder="Select client" className="jd-client-select"
          {...clientSelectProps(clients.map(clientChoice))}
          disabled={saving || sourceParsing} onChange={selectClient} />}
        <Select aria-label="Requisition" value={requisitionId || undefined} placeholder="Select requisition" showSearch optionFilterProp="label" className="jd-request-select"
          options={requisitions.map(row => ({ value: row.id, label: `${row.rfrNumber} · ${row.positionTitle}` }))}
          notFoundContent="No draft or approved hiring requests for this client"
          disabled={saving || sourceParsing || loading} onChange={selectRequisition} />
        <Button data-testid="jd-new-description" icon={<FileAddOutlined />} disabled={!selectedRequisition || requestReadOnly || saving || sourceParsing} onClick={startRevision}>{draft?.id ? 'Create revision' : 'New JD'}</Button>
        <Button data-testid="jd-new-vacancy" icon={<PlusOutlined />} disabled={saving || sourceParsing} onClick={() => withDraftGuard(() => navigate(`/recruitment/requisitions?new=1${clientId ? `&clientId=${clientId}` : ''}`))}>New vacancy</Button>
      </Space>
    </div>}

    {!embedded && selectedRequisition && <Collapse className="jd-context-summary" size="small"><Collapse.Panel key="request" header={<Space wrap><Typography.Text strong>{selectedRequisition.positionTitle}</Typography.Text><Typography.Text type="secondary">{selectedRequisition.rfrNumber}</Typography.Text><StatusTag status={selectedRequisition.status} /></Space>}>
      <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 3, xxl: 5 }}>
        <Descriptions.Item label="Request">{selectedRequisition.rfrNumber}</Descriptions.Item>
        <Descriptions.Item label="Department">{selectedRequisition.department || '—'}</Descriptions.Item>
        <Descriptions.Item label="Hiring type">{selectedRequisition.hiringType || '—'}</Descriptions.Item>
        <Descriptions.Item label="Openings">{selectedRequisition.numberOfOpenings}</Descriptions.Item>
        <Descriptions.Item label="Budget">{selectedRequisition.budgetAvailable ? `${selectedRequisition.currency} ${selectedRequisition.budgetAmount.toLocaleString()}` : 'Not specified'}</Descriptions.Item>
      </Descriptions>
      {!requestReadOnly && selectedRequisition.status !== 'Approved' && <Alert style={{ marginTop: 12 }} type="info" showIcon message="JD preparation is open" description="You can complete and save this JD now. Submit or approve it after the hiring request is approved." />}
    </Collapse.Panel></Collapse>}

    <Spin spinning={loading}>
      {!selectedRequisition ? <Card><Empty description={requisitions.length ? 'Select a hiring request to prepare its job description.' : 'No draft or approved hiring request exists for this client.'} /><Button icon={<FileAddOutlined />} onClick={openSourceDocument}>Start from a hiring document</Button></Card> : <div className="jd-simple-workspace">
        <Modal className="jd-history-modal" title={<Space><AuditOutlined /> JD version history</Space>} open={historyOpen} onCancel={() => setHistoryOpen(false)} footer={<Button icon={<PlusOutlined />} disabled={requestReadOnly || saving || sourceParsing} onClick={() => { startRevision(); setHistoryOpen(false) }}>New version</Button>}>
          {versionHistory}
          {!versions.length && <Alert showIcon type="info" message="No saved JD versions" description="Use New version to prepare a job description for this request." />}
        </Modal>

        {!draft ? <Card><Empty description="Create or select a version." /><Space><Button onClick={() => setHistoryOpen(true)}>Version history</Button><Button disabled={requestReadOnly || saving || sourceParsing} onClick={startRevision}>New version</Button></Space></Card> : <div className="jd-editor">
          <div className="jd-version-toolbar">
            <Space wrap>
              <Select aria-label="JD version" className="jd-version-select" disabled={saving || sourceParsing} value={draft.id || 0} onChange={chooseVersion} options={[
                ...(!draft.id ? [{ value: 0, label: `New draft · v${draft.versionNumber || versions.length + 1}` }] : []),
                ...versions.map(row => ({ value: row.id, label: `v${row.versionNumber} · ${row.status}` })),
              ]} />
              <StatusTag status={draft.status} />
              <Button type="text" icon={<AuditOutlined />} disabled={saving || sourceParsing} onClick={() => setHistoryOpen(true)}>Version history</Button>
            </Space>
              {!embedded && <Button icon={<FileTextOutlined />} onClick={openSourceDocument}>Source document</Button>}
          </div>
          <Alert type="info" showIcon message="Maintain ATS scoring criteria here" description="The uploaded document contains the detailed JD. Review skills, experience and screening requirements below. Re-entering the summary and responsibilities is optional." />
          {sourceFile && <HiringSourcePreview file={sourceFile} />}
          <Tabs className="jd-editor-steps" activeKey={editorStep} onChange={selectStep} items={[
            { key: 'role', label: <span data-testid="jd-step-role"><FileTextOutlined /> Optional description</span> },
            { key: 'screening', label: <span data-testid="jd-step-screening"><RobotOutlined /> ATS scoring criteria</span> },
          ]} />
          <RecruitmentWorkspaceLayout className="jd-section-workspace" ariaLabel="Job description editor" activeKey={editorSection} onChange={selectSection}
            navigation={editorStep === 'role' ? [
              { key: 'role', label: 'Role overview', description: 'Title, summary and purpose', icon: <FileTextOutlined /> },
              { key: 'responsibilities', label: 'Responsibilities', description: 'Outcomes and ownership', icon: <OrderedListOutlined />, badge: draft.responsibilities.filter(row => row.responsibilityText.trim()).length },
            ] : [
              { key: 'skills', label: 'Skills & ATS scoring', description: 'Must-have and preferred', icon: <RobotOutlined />, badge: draft.skills.length },
              { key: 'qualifications', label: 'Qualifications', description: 'Education and specialization', icon: <SafetyCertificateOutlined />, badge: draft.qualifications.length },
              { key: 'additional', label: 'Additional requirements', description: 'Certifications, languages, benefits', icon: <GiftOutlined />, badge: draft.certifications.length + draft.languages.length + draft.benefits.length },
            ]}
            footer={<div className="jd-editor-footer">
              <Typography.Text type="secondary">{readOnly ? `${draft.status} · v${draft.versionNumber}` : draftRequest ? 'JD / ATS stays in this browser until you save the hiring request' : embedded ? saving ? 'Saving JD draft…' : lastSaveNotice ? 'JD save needs attention · review the message above' : hasUserEdits ? 'JD changes will save automatically' : !draft.id ? 'New JD draft · use Save draft to store it' : 'JD draft saved' : draft.id ? 'Editing saved draft' : 'New draft · review prefilled details'}</Typography.Text>
              <Space wrap>
                {editorStep === 'role' && <Button icon={<ArrowRightOutlined />} onClick={() => selectStep('screening')}>Skills & screening</Button>}
                {!readOnly && !embedded && <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={sourceParsing || lengthIssues.length > 0} onClick={() => void saveDraft()}>{draft.id ? 'Update draft' : 'Save draft'}</Button>}
                {!readOnly && <Tooltip title={hasUnsavedChanges ? 'Save your current JD edits before approval' : !draft.id ? 'Save this JD first' : selectedRequisition.status !== 'Approved' ? 'Approve the hiring request before JD approval' : undefined}><Button icon={<SendOutlined />} disabled={!draft.id || hasUnsavedChanges || editingDisabled || selectedRequisition.status !== 'Approved'} onClick={openApprovalDialog}>{canDirectApprove ? 'Review approval route' : 'Submit for approval'}</Button></Tooltip>}
                {draft.status === 'Approved' && <Tooltip title={!selectedRequisition.openPositionId ? 'A linked vacancy is required for resume screening' : "Screening uses the vacancy's current approved JD and configured ATS rules"}><Button data-testid="jd-screen-resumes" type="primary" icon={<RobotOutlined />} disabled={!selectedRequisition.openPositionId || selectedRequisition.status !== 'Approved'} onClick={screenResumes}>Screen resumes</Button></Tooltip>}
              </Space>
            </div>}>
          <div className="jd-status-notices">
            {lengthIssues.length > 0 && <Alert data-testid="jd-field-length-error" type="error" showIcon message={`${lengthIssues.length} JD field${lengthIssues.length > 1 ? 's exceed' : ' exceeds'} the allowed length`} description={lengthIssues[0].message} action={<Button size="small" onClick={() => reviewLengthIssue(lengthIssues[0])}>Review field</Button>} />}
            {embedded && lastSaveNotice && <Alert data-testid="linked-jd-save-error" type="error" showIcon message={lastSaveNotice.title} description={<><p>{lastSaveNotice.message}</p><small style={{ overflowWrap: 'anywhere' }}>{lastSaveNotice.diagnostics}</small></>} />}
            {sourceUploadError && <Alert className="jd-source-review" data-testid="jd-source-upload-error" type="warning" showIcon message={sourceUploadError} action={<Button size="small" loading={saving} onClick={() => void retrySourceUpload()}>Retry attachment</Button>} />}
            {approvalProgress && <Alert className="jd-approval-progress" data-testid="jd-approval-progress" type="info" showIcon
              message={`Pending with ${approvalProgress.pendingApproverName || 'assigned approver'}`}
              description={[approvalProgress.currentStageName, approvalProgress.currentApproverType, approvalProgress.pendingSince ? `Since ${formatProgressDate(approvalProgress.pendingSince)}` : ''].filter(Boolean).join(' · ')}
              action={<Button size="small" icon={<ReloadOutlined />} loading={approvalProgressLoading} onClick={() => setApprovalProgressRefreshKey(value => value + 1)}>Refresh</Button>} />}
            {!approvalProgress && approvalProgressLoading && <Alert className="jd-approval-progress" type="info" showIcon message="Loading approval progress..." />}
            {approvalProgressError && <Alert className="jd-approval-progress" data-testid="jd-approval-progress-error" type="error" showIcon
              message="Approval progress could not be refreshed" description={approvalProgressError}
              action={<Button size="small" icon={<ReloadOutlined />} onClick={() => setApprovalProgressRefreshKey(value => value + 1)}>Try again</Button>} />}
            {readOnly && <Alert className="jd-readonly-alert" type={draft.status === 'Approved' ? 'success' : 'info'} showIcon message={requestReadOnly ? `Hiring request: ${selectedRequisition.status}` : `${draft.status} versions are immutable`} description={requestReadOnly ? 'Preparation is read-only in this request status. Administrators can review or delete existing JD versions from Version history.' : 'Create a new version to make changes without altering the historical approved JD.'} />}
          </div>
          {editorSection === 'role' && <Card size="small" title="Role overview">
            {!embedded && !readOnly && <div className="jd-source-import" data-testid="jd-source-import">
              <div><Typography.Text strong>Start with a hiring request or JD document</Typography.Text><Typography.Text type="secondary">Upload a PDF, DOCX or TXT. The original attaches when you save; ATS suggestions are optional.</Typography.Text></div>
              <label className={`jd-source-picker${editingDisabled ? ' is-disabled' : ''}`}><input data-testid="jd-source-file" type="file" accept=".pdf,.docx,.txt" disabled={editingDisabled} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void parseSourceFile(file) }} /><UploadOutlined /><span>{sourceParsing ? 'Reading document...' : sourceFile ? 'Choose another document' : 'Upload document'}</span></label>
            </div>}
            {sourceFile && <div className="jd-source-selection"><FileTextOutlined /><span>{sourceFile.name}</span><Tag color="orange">{saving && sourceUploadProgress > 0 ? `Attaching ${sourceUploadProgress}%` : 'Pending attachment'}</Tag><Button type="text" size="small" disabled={saving || sourceParsing} onClick={clearSourceDraft}>Remove file</Button><Button size="small" icon={<ReloadOutlined />} disabled={editingDisabled} onClick={() => void parseSourceFile(sourceFile, true)}>Suggest ATS criteria (optional)</Button></div>}
            {sourceReview && <Alert className="jd-source-review" data-testid="jd-source-review" type={sourceReview.fields.length ? 'info' : 'warning'} showIcon message={sourceReview.fields.length ? `Review prefilled sections: ${sourceReview.fields.join(', ')}` : 'Complete the JD manually'} description={<><span>Review suggested ATS criteria before saving. The uploaded document remains the detailed JD; client and hiring-request identity are unchanged.</span>{sourceReview.warnings.map((warning, index) => <div key={index}>{warning}</div>)}</>} />}
            {selectedRequisition.sourceDocumentName && <Alert className="jd-prefill-notice" type="info" showIcon message={`Source: ${selectedRequisition.sourceDocumentName}`} description="Use the original document for the detailed role description. Maintain only the criteria needed for resume scoring." />}
            <Form layout="vertical" disabled={editingDisabled}>
              <Row gutter={14}>
                <Col xs={24} lg={14}><Form.Item label="Public role title" required {...lengthFeedback('title', draft.title)}><Input aria-label="Public role title" aria-invalid={Boolean(jdTextLength('title', draft.title).error)} value={draft.title} onChange={event => patch({ title: event.target.value })} /></Form.Item></Col>
                <Col xs={24} lg={10}><Form.Item label="Internal position"><Input value={`${selectedRequisition.positionTitle} (${selectedRequisition.rfrNumber})`} disabled /></Form.Item></Col>
              </Row>
              <Form.Item label="Role summary (optional)" {...lengthFeedback('summary', draft.summary)}><Input.TextArea rows={3} value={draft.summary} onChange={event => patch({ summary: event.target.value })} /></Form.Item>
              <Form.Item label="Role purpose" {...lengthFeedback('rolePurpose', draft.rolePurpose)}><Input.TextArea rows={3} value={draft.rolePurpose} onChange={event => patch({ rolePurpose: event.target.value })} /></Form.Item>
            </Form>
          </Card>}

          {editorSection === 'responsibilities' && <RepeaterSection title="Responsibilities" description="Define measurable outcomes and ownership for this role." rows={draft.responsibilities} readOnly={editingDisabled}
            addLabel="Add responsibility" onAdd={() => patch({ responsibilities: [...draft.responsibilities, responsibility()] })}
            onChange={responsibilities => patch({ responsibilities })}
            render={(row, index, update) => <Form.Item {...lengthFeedback('responsibilityText', row.responsibilityText)}><Input.TextArea rows={2} value={row.responsibilityText} placeholder={`Responsibility ${index + 1}`} onChange={event => update({ responsibilityText: event.target.value })} /></Form.Item>} />}

          {editorSection === 'skills' && <div className="jd-skill-workspace">
            <Card size="small" title="Job skills" className="jd-skill-entry">
              <Form layout="vertical" disabled={editingDisabled}>
                <Form.Item label="Required skills" extra="Each skill: up to 180 characters. Type a skill and press Enter." validateStatus={draft.skills.some(row => row.isRequired && jdTextLength('skillName', row.skillName).error) ? 'error' : undefined} help={draft.skills.filter(row => row.isRequired).map(row => jdTextLength('skillName', row.skillName).error).find(Boolean) || undefined}><Select mode="tags" open={false} tokenSeparators={[',']} value={draft.skills.filter(row => row.isRequired).map(row => row.skillName)} placeholder="Add must-have skills" onChange={values => updateSkillNames(values, true)} /></Form.Item>
                <Form.Item label="Preferred skills" extra="Each skill: up to 180 characters. Type a skill and press Enter. These improve ranking without becoming mandatory." validateStatus={draft.skills.some(row => !row.isRequired && jdTextLength('skillName', row.skillName).error) ? 'error' : undefined} help={draft.skills.filter(row => !row.isRequired).map(row => jdTextLength('skillName', row.skillName).error).find(Boolean) || undefined}><Select mode="tags" open={false} tokenSeparators={[',']} value={draft.skills.filter(row => !row.isRequired).map(row => row.skillName)} placeholder="Add preferred skills" onChange={values => updateSkillNames(values, false)} /></Form.Item>
              </Form>
            </Card>
            <Collapse className="jd-skill-details" ghost><Collapse.Panel key="details" header={`Advanced ATS settings (${draft.skills.length})`}>
          <div className={`jd-weight-overview ${Math.abs(skillWeightTotal(draft.skills) - 100) < 0.01 ? 'is-balanced' : ''}`}>
            <div><Typography.Text strong>Cumulative skill weight</Typography.Text><Typography.Text type="secondary">All must-have and preferred skills together</Typography.Text></div>
            <Progress percent={Math.min(100, Math.max(0, skillWeightTotal(draft.skills)))} showInfo={false} status={Math.abs(skillWeightTotal(draft.skills) - 100) < 0.01 ? 'success' : 'normal'} />
            <output>{formatPercent(skillWeightTotal(draft.skills))}</output>
          </div>
          <RepeaterSection className="jd-skills-repeater" title="ATS skill details" description="Set the expected reviewer level and each skill's relative ATS weight." rows={draft.skills} readOnly={editingDisabled}
            addLabel="Add skill" onAdd={() => patch({ skills: distributeSkillWeights([...draft.skills, skill()]) })} onChange={skills => patch({ skills: normalizeSkillWeights(skills) })}
            render={(row, skillIndex, update) => <Row gutter={10}>
              <Col xs={24} md={16}><Form.Item label="Skill" required {...lengthFeedback('skillName', row.skillName)} validateStatus={!row.skillName.trim() || jdTextLength('skillName', row.skillName).error ? 'error' : undefined} help={!row.skillName.trim() ? 'Enter a skill or remove this row.' : jdTextLength('skillName', row.skillName).error || undefined}><Input value={row.skillName} placeholder="e.g. SAP MM" onChange={event => update({ skillName: event.target.value })} /></Form.Item></Col>
              <Col xs={24} md={8}><Form.Item label="Category" required><Select value={row.isRequired ? 'MustHave' : 'Preferred'} options={[{ value: 'MustHave', label: 'Must-have' }, { value: 'Preferred', label: 'Preferred' }]} onChange={value => update({ isRequired: value === 'MustHave' })} /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item label="Require skill-specific experience" extra="Off by default. Missing skill-years will not block ATS; the skill itself and total career experience are still checked."><Switch checked={row.minimumYears > 0} disabled={editingDisabled} onChange={required => update({ minimumYears: required ? 1 : 0 })} /></Form.Item></Col>
              {row.minimumYears > 0 && <Col xs={24} md={12}><Form.Item label="Minimum years for this skill" extra={row.isRequired ? 'Must-have: unverified duration needs review; insufficient duration fails this requirement.' : 'Preferred skill: affects scoring, not the must-have gate.'}><InputNumber min={0.1} max={80} step={0.5} value={row.minimumYears} disabled={editingDisabled} onChange={value => update({ minimumYears: Number(value || 0) })} /></Form.Item></Col>}
              <Col span={24}><Collapse className="jd-skill-advanced" ghost size="small"><Collapse.Panel key="advanced" header={<span>Advanced <Typography.Text type="secondary">{[
                  row.minimumProficiency,
                  `Weight ${formatPercent(row.weightPercent)}`,
                ].filter(Boolean).join(' · ')}</Typography.Text></span>}>
                <Row gutter={12}>
                  <Col xs={24} md={10}><Form.Item label={<Tooltip title="JD-based review depth used in ATS evidence. Intermediate is the safe average when the source does not specify a level.">Reviewer level</Tooltip>} {...lengthFeedback('minimumProficiency', row.minimumProficiency)}><Select value={row.minimumProficiency || 'Intermediate'} options={['Beginner', 'Intermediate', 'Advanced', 'Expert'].map(value => ({ value, label: value }))} onChange={value => update({ minimumProficiency: value })} /></Form.Item></Col>
                  <Col xs={24} md={14}><Form.Item label={<Tooltip title="Relative importance across all must-have and preferred skills. Moving this slider automatically redistributes the remaining weight.">Relative weight</Tooltip>}><div className="jd-weight-slider"><Slider min={0} max={100} step={0.01} value={Number(row.weightPercent || 0)} tooltip={{ formatter: value => formatPercent(Number(value || 0)) }} onChange={value => patch({ skills: adjustSkillWeight(draft.skills, skillIndex, Number(value ?? 0)) })} /><output>{formatPercent(Number(row.weightPercent || 0))}</output></div></Form.Item></Col>
                </Row>
              </Collapse.Panel></Collapse></Col>
            </Row>} />
            </Collapse.Panel></Collapse>
          </div>}

          {editorSection === 'qualifications' && <RepeaterSection title="Qualifications" description="Keep mandatory and preferred education requirements explicit." rows={draft.qualifications} readOnly={editingDisabled}
            addLabel="Add qualification" onAdd={() => patch({ qualifications: [...draft.qualifications, qualification()] })} onChange={qualifications => patch({ qualifications })}
            render={(row, index, update) => <Row gutter={10}>
              <Col xs={24} md={10}><Form.Item label="Qualification" required {...lengthFeedback('qualificationName', row.qualificationName)}><Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} aria-label={`Qualification ${index + 1}`} aria-invalid={Boolean(jdTextLength('qualificationName', row.qualificationName).error)} value={row.qualificationName} placeholder="e.g. B.Tech / MCA" onChange={event => update({ qualificationName: event.target.value })} /></Form.Item></Col>
              <Col xs={24} md={10}><Form.Item label="Specialization" {...lengthFeedback('specialization', row.specialization)}><Input aria-label={`Specialization ${index + 1}`} aria-invalid={Boolean(jdTextLength('specialization', row.specialization).error)} value={row.specialization} placeholder="Computer Science" onChange={event => update({ specialization: event.target.value })} /></Form.Item></Col>
              <Col xs={24} md={4}><Form.Item label="Mandatory"><Switch checked={row.isMandatory} onChange={isMandatory => update({ isMandatory })} /></Form.Item></Col>
            </Row>} />}

          {editorSection === 'additional' && <Card size="small" className="jd-additional-requirements" title={<div><Typography.Text strong>Additional role requirements</Typography.Text><Typography.Text type="secondary">Keep certifications, language expectations and candidate benefits organised in focused tabs.</Typography.Text></div>}>
            <Tabs
              className="jd-additional-tabs"
              activeKey={additionalTab}
              onChange={setAdditionalTab}
              items={[
                {
                  key: 'certifications',
                  label: <span data-testid="jd-additional-tab-certifications"><SafetyCertificateOutlined /> Certifications <Tag>{draft.certifications.length}</Tag></span>,
                  children: <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <div className="jd-proof-guidance" data-testid="jd-certification-proof-guidance"><SafetyCertificateOutlined /><div><Typography.Text strong>Candidate proof is optional</Typography.Text><Typography.Text type="secondary">Select a secure upload field only when this certificate must be collected from the candidate.</Typography.Text></div></div>
                    {!candidateProofOptions.length && <Alert data-testid="jd-certification-proof-setup-required" type="warning" showIcon message="No candidate proof upload is configured" description="In Settings > Attachments, add an active RECRUITMENT candidate-facing field configuration. Then add it as a Secure upload field in Form Builder and publish the form." />}
                    <RepeaterSection compact title="Certification requirements" description="List role-specific credentials, eligibility and whether evidence must be collected from the candidate." rows={draft.certifications} readOnly={editingDisabled} addLabel="Add certification" onAdd={() => patch({ certifications: [...draft.certifications, certification()] })} onChange={certifications => patch({ certifications })}
                      render={(row, index, update) => <Row className="jd-additional-row" gutter={[12, 8]}><Col xs={24} lg={12}><Form.Item label="Certification" {...lengthFeedback('certificationName', row.certificationName)}><Input value={row.certificationName} onChange={event => update({ certificationName: event.target.value })} /></Form.Item></Col><Col xs={24} sm={18} lg={8}><Form.Item label={<Tooltip title="Optional secure upload field for candidate evidence.">Candidate proof</Tooltip>}><Select data-testid={`jd-certification-proof-${index}`} disabled={!candidateProofOptions.length} allowClear showSearch optionFilterProp="label" placeholder={candidateProofOptions.length ? 'No proof required' : 'No upload field configured'} value={row.candidateProofAttachmentFieldConfigurationId || undefined} onChange={candidateProofAttachmentFieldConfigurationId => update({ candidateProofAttachmentFieldConfigurationId: candidateProofAttachmentFieldConfigurationId ?? null })} options={candidateProofOptions.map(option => ({ ...option, disabled: draft.certifications.some((item, itemIndex) => itemIndex !== index && item.candidateProofAttachmentFieldConfigurationId === option.value) }))} /></Form.Item></Col><Col xs={24} sm={6} lg={4}><Form.Item label="Mandatory"><Switch checked={row.isMandatory} onChange={isMandatory => update({ isMandatory })} /></Form.Item></Col></Row>} />
                  </Space>,
                },
                {
                  key: 'languages',
                  label: <span data-testid="jd-additional-tab-languages"><GlobalOutlined /> Languages <Tag>{draft.languages.length}</Tag></span>,
                  children: <RepeaterSection compact title="Language requirements" description="Capture the expected proficiency and whether each language is mandatory." rows={draft.languages} readOnly={editingDisabled} addLabel="Add language" onAdd={() => patch({ languages: [...draft.languages, language()] })} onChange={languages => patch({ languages })}
                    render={(row, _index, update) => <Row className="jd-additional-row" gutter={[12, 8]}><Col xs={24} md={10}><Form.Item label="Language" {...lengthFeedback('languageName', row.languageName)}><Input value={row.languageName} onChange={event => update({ languageName: event.target.value })} /></Form.Item></Col><Col xs={24} sm={18} md={10}><Form.Item label="Proficiency" {...lengthFeedback('proficiency', row.proficiency)}><Select value={row.proficiency || 'Professional'} options={['Basic', 'Conversational', 'Professional', 'Native'].map(value => ({ value, label: value }))} onChange={value => update({ proficiency: value })} /></Form.Item></Col><Col xs={24} sm={6} md={4}><Form.Item label="Mandatory"><Switch checked={row.isMandatory} onChange={isMandatory => update({ isMandatory })} /></Form.Item></Col></Row>} />,
                },
                {
                  key: 'benefits',
                  label: <span data-testid="jd-additional-tab-benefits"><GiftOutlined /> Benefits <Tag>{draft.benefits.length}</Tag></span>,
                  children: <RepeaterSection compact title="Candidate benefits" description="Describe the benefits candidates should see with this role." rows={draft.benefits} readOnly={editingDisabled} addLabel="Add benefit" onAdd={() => patch({ benefits: [...draft.benefits, benefit()] })} onChange={benefits => patch({ benefits })}
                    render={(row, _index, update) => <Row className="jd-additional-row" gutter={[12, 8]}><Col xs={24} md={10}><Form.Item label="Benefit" {...lengthFeedback('benefitName', row.benefitName)}><Input value={row.benefitName} onChange={event => update({ benefitName: event.target.value })} /></Form.Item></Col><Col xs={24} md={14}><Form.Item label="Description" {...lengthFeedback('description', row.description)}><Input value={row.description} placeholder="Optional candidate-facing detail" onChange={event => update({ description: event.target.value })} /></Form.Item></Col></Row>} />,
                },
              ]}
            />
          </Card>}
          </RecruitmentWorkspaceLayout>
        </div>}
      </div>}
    </Spin>

    <Modal width={860} title="Source documents" open={sourceDocumentsOpen} onCancel={() => setSourceDocumentsOpen(false)} footer={null} destroyOnClose>
      {selectedRequisition && selectedRequisition.id > 0 && <EntityAttachmentPanel key={`${selectedRequisition.id}-${attachmentRefresh}`} entityType="RECRUITMENT_REQUISITION" entityId={selectedRequisition.id} clientId={selectedRequisition.clientId} moduleCode="RECRUITMENT" formCodes={['HIRING_REQUEST']} title="Hiring documents" description="Original documents linked to this hiring request. Preview or download a saved version." readOnly />}
    </Modal>

    <Modal width={760} title="Review job-description approval route" open={approvalOpen} okText={approvalMode === 'direct' ? 'Approve directly' : 'Submit to workflow'} confirmLoading={saving}
      okButtonProps={{ disabled: approvalMode === 'workflow' && !workflowId }} onOk={() => void completeApprovalRoute()} onCancel={() => { setApprovalOpen(false); setWorkflowId(undefined) }}>
      {draft && <Descriptions bordered size="small" column={2} style={{ marginBottom: 16 }}>
        <Descriptions.Item label="Role">{draft.title}</Descriptions.Item>
        <Descriptions.Item label="Version">v{draft.versionNumber}</Descriptions.Item>
        <Descriptions.Item label="Hiring request">{selectedRequisition?.rfrNumber || '—'}</Descriptions.Item>
        <Descriptions.Item label="Openings">{selectedRequisition?.numberOfOpenings ?? '—'}</Descriptions.Item>
        <Descriptions.Item label="Summary" span={2}>{draft.summary}</Descriptions.Item>
        <Descriptions.Item label="Must-have skills" span={2}>{draft.skills.filter(row => row.isRequired).map(row => row.skillName).filter(Boolean).join(', ') || 'None'}</Descriptions.Item>
        <Descriptions.Item label="Preferred skills" span={2}>{draft.skills.filter(row => !row.isRequired).map(row => row.skillName).filter(Boolean).join(', ') || 'None'}</Descriptions.Item>
      </Descriptions>}
      {canDirectApprove && <Form layout="vertical"><Form.Item label="Approval route" required>
        <Radio.Group optionType="button" buttonStyle="solid" value={approvalMode} onChange={event => { setApprovalMode(event.target.value); setWorkflowId(undefined) }} options={[{ value: 'workflow', label: 'Send to approver' }, { value: 'direct', label: 'Approve directly' }]} />
      </Form.Item></Form>}
      {approvalMode === 'workflow' && <Alert showIcon type="info" message="The complete JD snapshot will be sent to My Tasks. This version becomes read-only while approval is pending." />}
      {approvalMode === 'workflow' ? <><Form layout="vertical" style={{ marginTop: 16 }}><Form.Item label="Job-description approval workflow" required>
        <Select value={workflowId} showSearch optionFilterProp="label" placeholder="Select the configured approval chain" onChange={setWorkflowId}
          options={approvalWorkflows.map(row => ({ value: row.id, label: `${row.name}${row.code ? ` · ${row.code}` : ''}` }))} />
      </Form.Item></Form>
      {!approvalWorkflows.length && <Alert type="warning" showIcon message="No JD approval workflow is configured" description="Only a workflow whose resource type is RecruitmentJobDescription is accepted. Configure one in Workflow Setup, or use direct approval if your role permits it." />}</> :
      <Alert type="warning" showIcon message="Direct approval is restricted to system administrators" description="This immediately approves the saved version, links it to the vacancy and records the administrator, timestamp and complete JD snapshot in the recruitment audit." />}
    </Modal>
  </section>
})

export default RecruitmentJobDescriptionManager

type OrderedRow = { id: number; displayOrder: number }
type RepeaterProps<T extends OrderedRow> = {
  className?: string
  title: string
  description?: string
  rows: T[]
  readOnly: boolean
  addLabel: string
  compact?: boolean
  onAdd: () => void
  onChange: (rows: T[]) => void
  render: (row: T, index: number, update: (value: Partial<T>) => void) => ReactNode
}

export function RepeaterSection<T extends OrderedRow>({ className, title, description, rows, readOnly, addLabel, compact, onAdd, onChange, render }: RepeaterProps<T>) {
  const update = (index: number, value: Partial<T>) => onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...value } : row))
  const remove = (index: number) => onChange(rows.filter((_row, rowIndex) => rowIndex !== index).map((row, rowIndex) => ({ ...row, displayOrder: rowIndex + 1 })))
  const move = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= rows.length) return
    const next = [...rows]; [next[index], next[target]] = [next[target], next[index]]
    onChange(next.map((row, rowIndex) => ({ ...row, displayOrder: rowIndex + 1 })))
  }
  return <Card size="small" className={['jd-repeater', compact ? 'is-compact' : '', className || ''].filter(Boolean).join(' ')} title={<div><Typography.Text strong>{title}</Typography.Text>{description && <Typography.Text type="secondary">{description}</Typography.Text>}</div>}
    extra={<Button size="small" icon={<PlusOutlined />} disabled={readOnly} onClick={onAdd}>{addLabel}</Button>}>
    {!rows.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`No ${title.toLowerCase()} added.`} /> : rows.map((row, index) => <Card key={`${row.id}-${index}`} size="small" className="jd-repeater-row">
      <div className="jd-repeater-actions">
        <Tag>{index + 1}</Tag>
        <Tooltip title="Move up"><Button size="small" icon={<ArrowUpOutlined />} disabled={readOnly || index === 0} onClick={() => move(index, -1)} /></Tooltip>
        <Tooltip title="Move down"><Button size="small" icon={<ArrowDownOutlined />} disabled={readOnly || index === rows.length - 1} onClick={() => move(index, 1)} /></Tooltip>
        <Tooltip title="Remove"><Button size="small" danger icon={<DeleteOutlined />} disabled={readOnly} onClick={() => remove(index)} /></Tooltip>
      </div>
      <div className="jd-repeater-content"><Form layout="vertical" disabled={readOnly}>{render(row, index, value => update(index, value))}</Form></div>
    </Card>)}
  </Card>
}

function StatusTag({ status }: { status: string }) {
  const color = status === 'Approved' ? 'green' : status === 'Pending Approval' ? 'blue' : status === 'Rejected' ? 'red' : status === 'Sent Back' ? 'orange' : 'gold'
  return <Tag color={color}>{status || 'Draft'}</Tag>
}

function formatProgressDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('en-IN')
}

export function blankDescription(request: RecruitmentRequisition): RecruitmentJobDescriptionVersion {
  const parsed = parsedSource(request.sourceParsedJson)
  const required = parsed.requiredSkills.length ? parsed.requiredSkills : splitTerms(request.requiredSkills)
  const preferred = parsed.preferredSkills.length ? parsed.preferredSkills : splitTerms(request.preferredSkills)
  const qualifications = parsed.qualifications.length ? parsed.qualifications : splitTerms(request.qualification)
  const responsibilities = parsed.responsibilities.length ? parsed.responsibilities : splitTerms(request.businessJustification || request.reasonForHiring)
  const skills = parsed.skillRequirements.length
    ? parsed.skillRequirements.map(row => ({ ...skill(row.skillName, row.isRequired), minimumYears: row.minimumYears, minimumProficiency: row.proficiency, weightPercent: row.weightPercent }))
    : [...required.map(name => skill(name, true)), ...preferred.map(name => skill(name, false))]
  const qualificationRows = parsed.qualificationRequirements.length
    ? parsed.qualificationRequirements.map(row => ({ ...qualification(row.qualificationName), specialization: row.specialization, isMandatory: row.isMandatory }))
    : qualifications.map(name => qualification(name))
  const certificationRows = parsed.certificationRequirements.length
    ? parsed.certificationRequirements.map(row => ({ ...certification(), certificationName: row.certificationName, isMandatory: row.isMandatory }))
    : parsed.certifications.length ? parsed.certifications.map(name => ({ ...certification(), certificationName: name })) : splitTerms(request.certifications).map(name => ({ ...certification(), certificationName: name }))
  const languageRows = parsed.languageRequirements.length
    ? parsed.languageRequirements.map(row => ({ ...language(), languageName: row.languageName, proficiency: row.proficiency, isMandatory: row.isMandatory }))
    : parsed.languages.length ? parsed.languages.map(name => ({ ...language(), languageName: name })) : splitTerms(request.languages).map(name => ({ ...language(), languageName: name }))
  return {
    id: 0, requisitionId: request.id, clientId: request.clientId, versionNumber: 1,
    title: request.positionTitle, summary: parsed.roleSummary || request.businessJustification || request.reasonForHiring || '',
    rolePurpose: parsed.rolePurpose || request.reasonForHiring || '', status: 'Draft', workflowInstanceId: null,
    responsibilities: (responsibilities.length ? responsibilities : ['']).map(responsibility),
    skills,
    qualifications: qualificationRows,
    certifications: certificationRows,
    languages: languageRows,
    benefits: parsed.benefits.length ? parsed.benefits.map(name => ({ ...benefit(), benefitName: name })) : splitTerms(request.benefits).map(name => ({ ...benefit(), benefitName: name })),
  }
}

type ParsedSkill = { skillName: string; isRequired: boolean; minimumYears: number; proficiency: string; weightPercent: number }
type ParsedQualification = { qualificationName: string; specialization: string; isMandatory: boolean }
type ParsedCertification = { certificationName: string; isMandatory: boolean; proofRequired: boolean }
type ParsedLanguage = { languageName: string; proficiency: string; isMandatory: boolean }
type ParsedSource = {
  roleSummary: string; rolePurpose: string; responsibilities: string[]; requiredSkills: string[]; preferredSkills: string[];
  qualifications: string[]; certifications: string[]; languages: string[]; benefits: string[];
  skillRequirements: ParsedSkill[]; qualificationRequirements: ParsedQualification[];
  certificationRequirements: ParsedCertification[]; languageRequirements: ParsedLanguage[]
}
const emptyParsedSource = (): ParsedSource => ({
  roleSummary: '', rolePurpose: '', responsibilities: [], requiredSkills: [], preferredSkills: [], qualifications: [], certifications: [], languages: [], benefits: [],
  skillRequirements: [], qualificationRequirements: [], certificationRequirements: [], languageRequirements: [],
})
function parsedSource(value: string): ParsedSource {
  try {
    const row = JSON.parse(value || '{}') as Record<string, unknown>
    const list = (items: unknown) => Array.isArray(items) ? items.map(item => String(item || '').trim()).filter(Boolean) : []
    const records = (items: unknown) => Array.isArray(items) ? items.filter(item => item && typeof item === 'object') as Array<Record<string, unknown>> : []
    return {
      roleSummary: String(row.roleSummary || ''), rolePurpose: String(row.rolePurpose || ''), responsibilities: list(row.responsibilities),
      requiredSkills: list(row.requiredSkills), preferredSkills: list(row.preferredSkills), qualifications: list(row.qualifications), certifications: list(row.certifications), languages: list(row.languages), benefits: list(row.benefits),
      skillRequirements: records(row.skillRequirements).map(item => ({ skillName: String(item.skillName || '').trim(), isRequired: item.isRequired !== false, minimumYears: Math.max(0, Number(item.minimumYears || 0)), proficiency: String(item.proficiency || ''), weightPercent: Math.max(0, Math.min(100, Number(item.weightPercent || 0))) })).filter(item => item.skillName),
      qualificationRequirements: records(row.qualificationRequirements).map(item => ({ qualificationName: String(item.qualificationName || '').trim(), specialization: String(item.specialization || '').trim(), isMandatory: item.isMandatory !== false })).filter(item => item.qualificationName),
      certificationRequirements: records(row.certificationRequirements).map(item => ({ certificationName: String(item.certificationName || '').trim(), isMandatory: item.isMandatory === true, proofRequired: item.proofRequired === true })).filter(item => item.certificationName),
      languageRequirements: records(row.languageRequirements).map(item => ({ languageName: String(item.languageName || '').trim(), proficiency: String(item.proficiency || '').trim(), isMandatory: item.isMandatory === true })).filter(item => item.languageName),
    }
  } catch { return emptyParsedSource() }
}

function descriptionSnapshot(value: RecruitmentJobDescriptionVersion) {
  // Save normalization removes incomplete rows; those rows still contain edits
  // that must not be silently discarded when changing job/client/version.
  const { id, requisitionId, title, summary, rolePurpose, responsibilities, skills,
    qualifications, certifications, languages, benefits } = value
  return JSON.stringify({ id, requisitionId, title, summary, rolePurpose, responsibilities,
    skills, qualifications, certifications, languages, benefits })
}

export function descriptionSuggestions(request: RecruitmentRequisition, result: RecruitmentRequestDocumentParseResult, certificationProofConfigurationId?: number) {
  const detected = new Set(result.detectedFields)
  const text = (key: keyof RecruitmentRequestDocumentParseResult['draft']) => detected.has(key) ? String(result.draft[key] || '') : ''
  const mapped = blankDescription({
    ...request,
    positionTitle: text('positionTitle'), businessJustification: text('businessJustification'), reasonForHiring: text('reasonForHiring'),
    requiredSkills: text('requiredSkills'), preferredSkills: text('preferredSkills'), qualification: text('qualification'),
    certifications: text('certifications'), languages: text('languages'), benefits: text('benefits'),
    sourceParsedJson: result.draft.sourceParsedJson || '',
  })
  if (certificationProofConfigurationId) {
    const structured = parsedSource(result.draft.sourceParsedJson || '')
    const proofNames = new Set(structured.certificationRequirements.filter(row => row.proofRequired).map(row => row.certificationName.toLocaleLowerCase()))
    mapped.certifications = mapped.certifications.map(row => proofNames.has(row.certificationName.toLocaleLowerCase())
      ? { ...row, candidateProofAttachmentFieldConfigurationId: certificationProofConfigurationId }
      : row)
  }
  const values: Partial<RecruitmentJobDescriptionVersion> = {}
  const fields: string[] = []
  const add = <K extends keyof RecruitmentJobDescriptionVersion>(key: K, label: string, value: RecruitmentJobDescriptionVersion[K], populated: boolean) => {
    if (!populated) return
    Object.assign(values, { [key]: value })
    fields.push(label)
  }
  add('title', 'Title', mapped.title, Boolean(mapped.title.trim()))
  add('summary', 'Summary', mapped.summary, Boolean(mapped.summary.trim()))
  add('rolePurpose', 'Purpose', mapped.rolePurpose, Boolean(mapped.rolePurpose.trim()))
  add('responsibilities', 'Responsibilities', mapped.responsibilities, mapped.responsibilities.some(row => Boolean(row.responsibilityText.trim())))
  add('skills', 'Skills', mapped.skills, mapped.skills.length > 0)
  add('qualifications', 'Qualifications', mapped.qualifications, mapped.qualifications.length > 0)
  add('certifications', 'Certifications', mapped.certifications, mapped.certifications.length > 0)
  add('languages', 'Languages', mapped.languages, mapped.languages.length > 0)
  add('benefits', 'Benefits', mapped.benefits, mapped.benefits.length > 0)
  return { values, fields }
}

/** Retain existing rows and their scoring/proof settings; append newly detected requirements. */
export function mergeDescriptionSuggestions(current: RecruitmentJobDescriptionVersion, values: Partial<RecruitmentJobDescriptionVersion>): RecruitmentJobDescriptionVersion {
  const merge = <T extends OrderedRow>(existing: T[], suggested: T[] | undefined, name: (row: T) => string): T[] => {
    if (!suggested?.length) return existing
    const rows = existing.filter(row => name(row).trim())
    const names = new Set(rows.map(row => name(row).trim().toLocaleLowerCase()))
    for (const row of suggested) {
      const key = name(row).trim().toLocaleLowerCase()
      if (!key || names.has(key)) continue
      rows.push(row)
      names.add(key)
    }
    return rows.map((row, index) => ({ ...row, displayOrder: index + 1 }))
  }
  return {
    ...current, ...values,
    responsibilities: merge(current.responsibilities, values.responsibilities, row => row.responsibilityText),
    skills: merge(current.skills, values.skills, row => row.skillName),
    qualifications: merge(current.qualifications, values.qualifications, row => `${row.qualificationName} ${row.specialization}`),
    certifications: merge(current.certifications, values.certifications, row => row.certificationName),
    languages: merge(current.languages, values.languages, row => row.languageName),
    benefits: merge(current.benefits, values.benefits, row => row.benefitName),
  }
}

export function cloneDescription(source: RecruitmentJobDescriptionVersion): RecruitmentJobDescriptionVersion {
  const reset = <T extends { id: number; jobDescriptionVersionId: number; displayOrder: number }>(rows: T[]) => rows.map((row, index) => ({ ...row, id: localId(), jobDescriptionVersionId: 0, displayOrder: index + 1 }))
  return {
    ...source, id: 0, versionNumber: source.versionNumber + 1, status: 'Draft', workflowInstanceId: null,
    approvedByUserId: null, approvedAtUtc: null,
    responsibilities: reset(source.responsibilities), skills: reset(source.skills), qualifications: reset(source.qualifications),
    certifications: reset(source.certifications), languages: reset(source.languages), benefits: reset(source.benefits),
  }
}

export function normalizeDescription(source: RecruitmentJobDescriptionVersion) {
  const order = <T extends { displayOrder: number }>(rows: T[]) => rows.map((row, index) => ({ ...row, displayOrder: index + 1 }))
  return {
    id: source.id, requisitionId: source.requisitionId, title: source.title.trim(), summary: source.summary.trim(), rolePurpose: source.rolePurpose.trim(),
    responsibilities: order(source.responsibilities.filter(row => row.responsibilityText.trim()).map(row => ({ ...row, responsibilityText: row.responsibilityText.trim() }))),
    skills: order(source.skills.filter(row => row.skillName.trim()).map(row => ({ ...row, skillName: row.skillName.trim() }))),
    qualifications: order(source.qualifications.filter(row => row.qualificationName.trim()).map(row => ({ ...row, qualificationName: row.qualificationName.trim(), specialization: row.specialization.trim() }))),
    certifications: order(source.certifications.filter(row => row.certificationName.trim()).map(row => ({ ...row, certificationName: row.certificationName.trim() }))),
    languages: order(source.languages.filter(row => row.languageName.trim()).map(row => ({ ...row, languageName: row.languageName.trim() }))),
    benefits: order(source.benefits.filter(row => row.benefitName.trim()).map(row => ({ ...row, benefitName: row.benefitName.trim(), description: row.description.trim() }))),
  }
}

function applyEditableJdDefaults(source: RecruitmentJobDescriptionVersion): RecruitmentJobDescriptionVersion {
  const level = inferredReviewerLevel(source.title)
  const specialization = inferredSpecialization(source.title)
  return {
    ...source,
    skills: normalizeSkillWeights(source.skills.map(row => ({ ...row, minimumProficiency: row.minimumProficiency || level }))),
    qualifications: source.qualifications.length
      ? source.qualifications.map(row => ({ ...row, specialization: row.specialization || specialization }))
      : [{ ...qualification("Bachelor's degree or equivalent"), specialization }],
    certifications: source.certifications.length
      ? source.certifications
      : [{ ...certification(), certificationName: inferredCertification(source.title) }],
    languages: source.languages.length
      ? source.languages.map(row => ({ ...row, proficiency: row.proficiency || 'Professional', isMandatory: row.languageName.trim().toLowerCase() === 'english' ? true : row.isMandatory }))
      : [{ ...language(), languageName: 'English', proficiency: 'Professional', isMandatory: true }],
    benefits: source.benefits.length
      ? source.benefits
      : [{ ...benefit(), benefitName: 'As per company norms' }],
  }
}

function inferredReviewerLevel(title: string) {
  if (/lead|manager|supervisor|senior|architect|head/i.test(title)) return 'Advanced'
  if (/junior|trainee|intern|associate/i.test(title)) return 'Beginner'
  return 'Intermediate'
}

function inferredSpecialization(title: string) {
  if (/data|analytics|fraud/i.test(title)) return 'Data Science, Statistics, Computer Science or a related discipline'
  if (/database|software|application|developer|architect|cloud|devops|platform/i.test(title)) return 'Computer Science, Information Technology or a related discipline'
  return 'Relevant discipline for the role'
}

function inferredCertification(title: string) {
  if (/data|analytics|fraud/i.test(title)) return 'Relevant data analytics or fraud-risk certification (preferred)'
  if (/database/i.test(title)) return 'Relevant database technology certification (preferred)'
  if (/cloud|devops|platform/i.test(title)) return 'Relevant cloud or DevOps certification (preferred)'
  if (/software|application|developer|architect/i.test(title)) return 'Relevant software development certification (preferred)'
  return 'Relevant professional certification (preferred)'
}

function skillWeightTotal(rows: RecruitmentJdSkillRequirement[]) { return rows.reduce((sum, row) => sum + Number(row.weightPercent || 0), 0) }
function formatPercent(value: number) { return `${value.toFixed(value % 1 ? 2 : 0)}%` }

function distributeSkillWeights(rows: RecruitmentJdSkillRequirement[]) {
  return allocateSkillWeights(rows, rows.map(row => row.isRequired ? 2 : 1), 100)
}

function normalizeSkillWeights(rows: RecruitmentJdSkillRequirement[]) {
  if (!rows.length) return rows
  const current = rows.map(row => Math.max(0, Number(row.weightPercent || 0)))
  return current.some(Boolean) ? allocateSkillWeights(rows, current, 100) : distributeSkillWeights(rows)
}

function adjustSkillWeight(rows: RecruitmentJdSkillRequirement[], targetIndex: number, requestedValue: number) {
  if (!rows.length) return rows
  if (rows.length === 1) return rows.map(row => ({ ...row, weightPercent: 100 }))
  const target = Math.round(Math.min(100, Math.max(0, requestedValue)) * 100) / 100
  const remainingRows = rows.filter((_row, index) => index !== targetIndex)
  const currentFactors = remainingRows.map(row => Math.max(0, Number(row.weightPercent || 0)))
  const factors = currentFactors.some(Boolean) ? currentFactors : remainingRows.map(() => 1)
  const balancedOthers = allocateSkillWeights(remainingRows, factors, 100 - target)
  let otherIndex = 0
  return rows.map((row, index) => index === targetIndex
    ? { ...row, weightPercent: target }
    : { ...balancedOthers[otherIndex++] })
}

function allocateSkillWeights(rows: RecruitmentJdSkillRequirement[], factors: number[], totalPercent: number) {
  if (!rows.length) return rows
  const totalBasisPoints = Math.max(0, Math.round(totalPercent * 100))
  const safeFactors = factors.map(value => Math.max(0, Number(value || 0)))
  const factorTotal = safeFactors.reduce((sum, value) => sum + value, 0) || rows.length
  const effective = safeFactors.some(Boolean) ? safeFactors : rows.map(() => 1)
  const exact = effective.map(value => value * totalBasisPoints / factorTotal)
  const units = exact.map(Math.floor)
  let remainder = totalBasisPoints - units.reduce((sum, value) => sum + value, 0)
  exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
    .forEach(row => { if (remainder-- > 0) units[row.index] += 1 })
  return rows.map((row, index) => ({ ...row, weightPercent: units[index] / 100 }))
}

function lengthFeedback(field: JdTextField, value: string) {
  const state = jdTextLength(field, value)
  return { validateStatus: state.error ? 'error' as const : undefined, help: state.error || undefined, extra: state.counter }
}

export function validateDescription(row: RecruitmentJobDescriptionVersion) {
  if (!row.title.trim()) return 'Enter the job title.'
  const lengthIssue = jdFieldLengthIssues(row)[0]
  if (lengthIssue) return lengthIssue.message
  if (!row.skills.length) return 'Add at least one must-have or preferred skill.'
  if (row.skills.some(item => !item.skillName.trim())) return 'Enter a name for every skill row, or remove the blank row.'
  if (!row.skills.some(item => item.isRequired)) return 'Add at least one must-have skill.'
  if (row.skills.some(item => item.weightPercent < 0 || item.weightPercent > 100)) return 'Every ATS skill weight must be between 0 and 100.'
  for (const required of [true, false]) {
    const group = row.skills.filter(item => item.isRequired === required)
    if (group.some(item => item.weightPercent > 0) && group.some(item => item.weightPercent <= 0)) return `Give every ${required ? 'must-have' : 'preferred'} skill a weight, or leave the whole group at zero for equal weighting.`
  }
  const totalWeight = skillWeightTotal(row.skills)
  if (totalWeight > 0 && Math.abs(totalWeight - 100) > 0.01) return `Cumulative ATS skill weight must be exactly 100%. It is currently ${formatPercent(totalWeight)}.`
  return ''
}

function splitTerms(value: string) { return (value || '').split(/[,;\n]/).map(item => item.trim()).filter(Boolean) }
function responsibility(text = ''): RecruitmentJdResponsibility { return { id: localId(), jobDescriptionVersionId: 0, responsibilityText: text, displayOrder: 100 } }
function skill(name = '', isRequired = true): RecruitmentJdSkillRequirement { return { id: localId(), jobDescriptionVersionId: 0, skillId: null, skillName: name, isRequired, minimumYears: 0, minimumProficiency: 'Intermediate', weightPercent: 0, displayOrder: 100 } }
function qualification(name = ''): RecruitmentJdQualificationRequirement { return { id: localId(), jobDescriptionVersionId: 0, qualificationName: name, specialization: '', isMandatory: true, displayOrder: 100 } }
function certification(): RecruitmentJdCertificationRequirement { return { id: localId(), jobDescriptionVersionId: 0, certificationName: '', isMandatory: false, displayOrder: 100 } }
function language(): RecruitmentJdLanguageRequirement { return { id: localId(), jobDescriptionVersionId: 0, languageName: '', proficiency: 'Professional', isMandatory: false, displayOrder: 100 } }
function benefit(): RecruitmentJdBenefit { return { id: localId(), jobDescriptionVersionId: 0, benefitName: '', description: '', displayOrder: 100 } }
