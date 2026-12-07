import RecruitmentDeleteConfirm from './RecruitmentDeleteConfirm'
import RecruitmentReportViewMenu from './RecruitmentReportViewMenu'
import { atsOverrideFeedback } from '../utils/atsOverrideFeedback'
import type { EligibilityReviewContext } from '../types/recruitmentEligibilityReview'
import RecruitmentEligibilityBadge, { RecruitmentEligibilityReasons } from './RecruitmentEligibilityBadge'
import { useRecruitmentRefresh } from '../hooks/useRecruitmentRefresh'
import RecruitmentEligibilityReviewButton from './RecruitmentEligibilityReviewButton'
import RecruitmentApplicationDecisionAction from './RecruitmentApplicationDecisionAction'
import { recruitmentEligibility, isRecruitmentPipelineCandidate } from '../utils/recruitmentEligibility'
import RecruitmentPanelMomAction from './RecruitmentPanelMomAction'
import { useRecruitmentPreference, useRecruitmentView } from '../hooks/useRecruitmentPreferences'
import { PageHeaderPortal } from './layout/AppPageHeader'
import RecruitmentDocumentRosterLauncher from './RecruitmentDocumentRoster'
import { getJsonResult, postJson } from '../services/apiClient'
import RecruitmentNegotiationAction from './RecruitmentNegotiationAction'
import CandidateEditorDrawer from './RecruitmentCandidateEditorDrawer'
import RecruitmentCandidateTerms, { CandidateTermBadge } from './RecruitmentCandidateTerms'
import { candidateTermText } from '../utils/recruitmentCandidateTerms'
import CandidateProfileFields from './RecruitmentCandidateProfileFields'
import CandidateTrackingPreview from './CandidateTrackingPreview'
import { interviewReady } from '../services/recruitmentInterviewEligibility'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Avatar, Button, Card, Checkbox, Drawer, Dropdown, Empty, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Tabs, Tag, Tooltip } from 'antd'
import { BranchesOutlined, CalendarOutlined, DeleteOutlined, EditOutlined, FileSearchOutlined, MailOutlined, PhoneOutlined, PlusOutlined, RobotOutlined, SearchOutlined, UploadOutlined, UserAddOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import RecruitmentRecordList, { RecruitmentQuickFilters, RecruitmentFilterPanel } from './RecruitmentRecordList'
import OfferLetterPreview from './OfferLetterPreview'
import FinalOfferActions from './FinalOfferActions'
import FinalOfferSettings from './FinalOfferSettings'
import OfferDocumentRequestFields from './OfferDocumentRequestFields'
import { useOfferDocumentRequests } from '../hooks/useOfferDocumentRequests'
import { useRecruitmentMailComposer } from '../hooks/useRecruitmentMailComposer'
import { getOfferReleaseIntent, type OfferReleaseIntent } from '../services/recruitmentTalentService'
import RecruitmentMailComposerFields from './RecruitmentMailComposerFields'
import RecruitmentMailConversation from './RecruitmentMailConversation'
import EntityAttachmentPanel, { type EntityAttachmentDraft } from './EntityAttachmentPanel'
import RecruitmentAtsScoreDetails from './RecruitmentAtsScoreDetails'
import RecruitmentInterviewEditor from './RecruitmentInterviewEditor'
import { getInternalInterviewCapabilities } from '../services/internalInterviewService'
import InternalInterviewDashboard from './InternalInterviewDashboard'
import RecruitmentBatchInterviewEditor from './RecruitmentBatchInterviewEditor'
import RecruitmentInterviewRounds from './RecruitmentInterviewRounds'
import RecruitmentEditorDrawer from './RecruitmentEditorDrawer'
import RecruitmentGlobalTalentPool from './RecruitmentGlobalTalentPool'
import RecruitmentOfferJoiningWorkspace from './RecruitmentOfferJoiningWorkspace'
import RecruitmentImportedJourneys from './RecruitmentImportedJourneys'
import RecruitmentOfferDeleteAction from './RecruitmentOfferDeleteAction'
import { allRecruitmentOffers } from '../utils/recruitmentOfferLists'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
import type { JoiningRecord } from '../utils/recruitmentJoiningSelection'
import RecruitmentInternalCandidateForm from './RecruitmentInternalCandidateForm'
import RecruitmentResumeIntake, { type RecruitmentResumeIntakeMode } from './RecruitmentResumeIntake'
import SearchSelect, { selectOptions } from './SearchSelect'
import { getEntityAttachments, openAttachmentWithTicket, uploadEntityAttachment } from '../services/attachmentService'
import { getClients } from '../services/payrollService'
import { getRecruitmentOpenPositions } from '../services/recruitmentService'
import { getEmployeeManagerUsers, getWorkLocations } from '../services/settingsService'
import { completeCandidateChecklistItem, convertCandidateToEmployee, previewEmployeeConversion, type EmployeeConversionPreview, createApplication, deleteApplication, deleteCandidate, deleteInterview, generateOfferLetter, getApplications, getCandidate, getCandidates, getInterviews, getOffers, moveApplicationCandidateToGlobalTalentPool, moveApplicationsToGlobalTalentPool, overrideApplicationScore, saveCandidate, saveCandidateProfileSections, saveOffer, scoreApplication, sendInterviewInvite, updateOfferStatus, uploadCandidateResume } from '../services/recruitmentTalentService'
import { useAuthSession } from './AuthGate'
import type { AttachmentFieldConfiguration, Client, ConvertCandidateToEmployeeRequest, EntityAttachment, RecruitmentApplicationScore, RecruitmentCandidate, RecruitmentCandidateApplication, RecruitmentCandidateCertification, RecruitmentCandidateDetail, RecruitmentCandidateEducation, RecruitmentCandidateExperience, RecruitmentCandidateChecklistItem, RecruitmentInterview, RecruitmentOffer, RecruitmentOpenPosition, SaveRecruitmentCandidate, WorkLocation, WorkflowApprover } from '../types/payroll'
import { useToast } from './ToastProvider'
import { formatApiDateTime } from '../utils/apiDateTime'
import { useRecruitmentAgenticTask, type RecruitmentAgenticContext } from './agentic/RecruitmentAgenticContext'
import { agenticApplicationContext, agenticContextRow, agenticResumeReceiptContext } from '../utils/agenticTalentContext'
import './RecruitmentTalentWorkspace.css'

type Mode = 'candidates' | 'applications' | 'interviewQueue' | 'interviews' | 'offers'
const candidate0: SaveRecruitmentCandidate = { id: 0, clientId: 0, firstName: '', lastName: '', email: '', phone: '', currentCompany: '', currentTitle: '', totalExperienceMonths: 0, currentLocation: '', preferredLocationsJson: '[]', noticePeriodDays: null, currentCtc: null, expectedCtc: null, highestQualification: '', sourceType: 'Direct', sourceReferenceId: null, profileStatus: 'Active', consentStatus: 'Pending', consentCapturedAt: null, retentionUntil: null }
const conversion0: ConvertCandidateToEmployeeRequest = { employeeCode: '', dateOfJoining: '', workEmail: '', gender: '', department: '', designation: '', grade: '', workLocationId: 0, reportingManagerId: 0, reportingManagerUserId: null, portalAccess: true, salaryStructureId: '', annualCtc: 0 }
const canApplyCandidate = (row: RecruitmentCandidate) => row.profileStatus === 'Active' && row.consentStatus !== 'Revoked' && (!row.retentionUntil || new Date(row.retentionUntil).getTime() >= Date.now())
const canMoveApplication = (row: RecruitmentCandidateApplication) => !['Rejected', 'Withdrawn', 'Joined'].includes(row.currentStage) && !row.currentStage.startsWith('Offer')
type ApplicationQuickFilter = 'all' | 'new' | 'needs-score' | 'scored' | 'review' | 'ineligible' | 'pipeline' | 'rejected'
const rejectedApplication = (row: RecruitmentCandidateApplication) => /reject|withdraw/i.test(`${row.currentStage} ${row.currentStatus}`)
const newApplication = (row: RecruitmentCandidateApplication) => /new|application|intake/i.test(row.currentStage || '')
const publicJobApplication = (row: RecruitmentCandidateApplication) => /public\s*job|career/i.test(row.sourceType || '')
const canOverrideAts = (row: RecruitmentCandidateApplication) => row.atsScore != null
  && !row.atsOverridden
  && (row.atsScore < (row.atsShortlistThreshold || 60) || /ineligible|needsreview/i.test(row.scoreStatus || ''))
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('') || 'C'
const experienceLabel = (months: number) => months > 0 ? `${Math.floor(months / 12)}y ${months % 12}m` : 'Not specified'

function NewInterviewMenu({ onSelect }: { onSelect: (startNow: boolean) => void }) {
  return <Dropdown menu={{ items: [
    { key: 'later', label: 'Create a meeting for later', icon: <CalendarOutlined /> },
    { key: 'now', label: 'Start an instant meeting', icon: <CalendarOutlined /> },
  ], onClick: ({ key }) => onSelect(key === 'now') }}>
    <Button type="primary" icon={<CalendarOutlined />}>New interview</Button>
  </Dropdown>
}

function AddCandidateMenu({ onSelect }: { onSelect: (target: 'talentPool' | 'job') => void }) {
  return <Dropdown trigger={['hover']} menu={{ items: [
    { key: 'talentPool', label: 'Add to Talent Pool', icon: <UserAddOutlined /> },
    { key: 'job', label: 'Add candidate to job', icon: <UploadOutlined /> },
  ], onClick: ({ key }) => onSelect(key as 'talentPool' | 'job') }}>
    <Button icon={<UserAddOutlined />}>Add candidate</Button>
  </Dropdown>
}

export default function RecruitmentTalentWorkspace({ mode, initialClientId = 0, negotiationMode = false }: { mode: Mode; initialClientId?: number; negotiationMode?: boolean }) {
  const recordView = useRecruitmentView()
  const navigate = useNavigate()
  const location = useLocation()
  const notify = useToast()
  const session = useAuthSession()
  const canDeleteRecruitmentData = Boolean(session?.user.permissions.includes('settings.manage'))
  const canManageOffers = hasRecruitmentPermission(session?.user, 'recruitment.offer.manage', 'recruitment.proposal.manage')
  const canIssueOffers = hasRecruitmentPermission(session?.user, 'recruitment.offer.issue')
  const canCloseOffers = hasRecruitmentPermission(session?.user, 'recruitment.offer.manage')
  const canOpenEmployeeLists = hasRecruitmentPermission(session?.user, 'recruitment.candidate.manage', 'recruitment.offer.manage', 'recruitment.offer.issue')
  const canScheduleInterviews = !!session?.user.permissions.some(permission => ['recruitment.interview.schedule', 'recruitment.manage', 'settings.manage'].includes(permission))
  const canManageCandidates = hasRecruitmentPermission(session?.user, 'recruitment.candidate.manage')
  const canRunAts = !!session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage'].includes(permission))
  const canConvertEmployees = !!session?.user.permissions.some(permission => ['employees.manage', 'settings.manage'].includes(permission))
  const [agenticDataReady, setAgenticDataReady] = useState(false)
  const [agenticResumePositionId, setAgenticResumePositionId] = useState(0)
  const [agenticResumePostingId, setAgenticResumePostingId] = useState<number | null>(null)
  const [agenticReview, setAgenticReview] = useState<{ kind: 'screening' | 'documents'; candidateId: number; applicationId: number } | null>(null)
  const [agenticNegotiationApplicationId, setAgenticNegotiationApplicationId] = useState(0)
  const [agenticFinalOffer, setAgenticFinalOffer] = useState<RecruitmentOffer | null>(null)
  const [agenticBatchPositionId, setAgenticBatchPositionId] = useState(0)
  const [agenticReturnOpen, setAgenticReturnOpen] = useState(false)
  const [bulkReturning, setBulkReturning] = useState(false)
  const [bulkReturnError, setBulkReturnError] = useState('')
  const [clients, setClients] = useState<Client[]>([])
  const [workLocations, setWorkLocations] = useState<WorkLocation[]>([])
  const [panelUsers, setPanelUsers] = useState<WorkflowApprover[]>([])
  const [positions, setPositions] = useState<RecruitmentOpenPosition[]>([])
  const [candidates, setCandidates] = useState<RecruitmentCandidate[]>([])
  const [applications, setApplications] = useState<RecruitmentCandidateApplication[]>([])
  const [interviews, setInterviews] = useState<RecruitmentInterview[]>([])
  const [internalInterviewsEnabled, setInternalInterviewsEnabled] = useState(false)
  useEffect(() => { if (mode === 'interviews') void getInternalInterviewCapabilities().then(value => setInternalInterviewsEnabled(value.enabled)) }, [mode])
  const [offers, setOffers] = useState<RecruitmentOffer[]>([])
  const [rosterOpenRequest, setRosterOpenRequest] = useState(0)
  const [candidateDraft, setCandidateDraft] = useState<SaveRecruitmentCandidate | null>(null)
  const [detail, setDetail] = useState<RecruitmentCandidateDetail | null>(null)
  const [resumeApplicationId, setResumeApplicationId] = useState<number | null>(null)
  const [candidateAttachments, setCandidateAttachments] = useState<EntityAttachment[]>([])
  const [applicationDraft, setApplicationDraft] = useState({ candidateId: 0, positionId: 0, sourceType: 'Direct' })
  const [interviewDraft, setInterviewDraft] = useState<{ applicationId: number; interview?: RecruitmentInterview; standalone?: boolean; startNow?: boolean; initialDecision?: 'Selected' | 'Rejected' } | null>(null)
  const [feedbackInterview, setFeedbackInterview] = useState<RecruitmentInterview | null>(null)
  useEffect(() => {
    if (mode !== 'interviews') return
    const query = new URLSearchParams(location.search)
    const feedbackId = Number(query.get('feedbackInterviewId') || 0)
    const decisionId = Number(query.get('decisionInterviewId') || 0)
    const interview = interviews.find(row => row.id === (feedbackId || decisionId))
    if (!interview) return // Only the existing server-authorized interview list can open the drawer.
    if (feedbackId) setFeedbackInterview(interview)
    else if (decisionId) setInterviewDraft({ applicationId: interview.applicationId, interview })
    query.delete('feedbackInterviewId'); query.delete('decisionInterviewId')
    navigate(`${location.pathname}${query.size ? `?${query}` : ''}`, { replace: true })
  }, [mode, interviews, location.pathname, location.search, navigate])
  const [offerDraft, setOfferDraft] = useState<Partial<RecruitmentOffer> & { applicationId: number } | null>(null)
  const [offerStatusDraft, setOfferStatusDraft] = useState<{ row: RecruitmentOffer; status: 'Rejected' | 'Negotiation' | 'Withdrawn'; reason: string } | null>(null)
  const [offerDocumentRelease, setOfferDocumentRelease] = useState<RecruitmentOffer | null>(null)
  const [offerDocumentBusy, setOfferDocumentBusy] = useState(false)
  const [offerDocumentAttempted, setOfferDocumentAttempted] = useState(false)
  const [offerDocumentError, setOfferDocumentError] = useState('')
  const [offerConversation, setOfferConversation] = useState<{ clientId: number; sourceId: number; sourceType: 'Offer' | 'Roster'; candidateName: string } | null>(null)
  const [offerReleaseIntent, setOfferReleaseIntent] = useState<{ offerId: number; value: OfferReleaseIntent | null; error: string }>({ offerId: 0, value: null, error: '' })
  const [offerReleaseIntentRevision, setOfferReleaseIntentRevision] = useState(0)
  useEffect(() => {
    const offerId = offerDocumentRelease?.id || 0
    let active = true
    setOfferReleaseIntent({ offerId, value: null, error: '' })
    if (offerId) void getOfferReleaseIntent(offerId).then(result => {
      if (active) setOfferReleaseIntent({ offerId, value: result.ok ? result.data : null, error: result.ok ? '' : result.error || 'Unable to check offer approval requirements.' })
    }).catch(() => { if (active) setOfferReleaseIntent({ offerId, value: null, error: 'Unable to check offer approval requirements. Retry before submitting.' }) })
    return () => { active = false }
  }, [offerDocumentRelease?.id, offerReleaseIntentRevision])
  const releaseIntent = offerReleaseIntent.offerId === offerDocumentRelease?.id ? offerReleaseIntent.value : null
  const releaseSendsEmail = !!releaseIntent && !releaseIntent.requiresApproval
  const offerDocuments = useOfferDocumentRequests(offerDocumentRelease?.clientId || 0, !!offerDocumentRelease)
  const offerComposer = useRecruitmentMailComposer(releaseSendsEmail ? offerDocumentRelease?.clientId || 0 : 0, `native:${offerDocumentRelease?.id || 0}`)
  const [checklistDraft, setChecklistDraft] = useState<{ item: RecruitmentCandidateChecklistItem; attachmentPublicId: string } | null>(null)
  const [conversionPreview, setConversionPreview] = useState<EmployeeConversionPreview | null>(null)
  const [conversionBusy, setConversionBusy] = useState(false)
  const [conversionDraft, setConversionDraft] = useState<{ applicationId: number; data: ConvertCandidateToEmployeeRequest } | null>(null)
  const [profileDraft, setProfileDraft] = useState<{ experience: RecruitmentCandidateExperience[]; education: RecruitmentCandidateEducation[]; certifications: RecruitmentCandidateCertification[] } | null>(null)
  const [scoreOverrideNotice, setScoreOverrideNotice] = useState<{ applicationId: number; cutoff: number; review: EligibilityReviewContext | null } | null>(null)
  const [scoreOverrideDraft, setScoreOverrideDraft] = useState<{ row: RecruitmentApplicationScore; score: number; reason: string } | null>(null)
  const [resumeIntakeMode, setResumeIntakeMode] = useState<RecruitmentResumeIntakeMode | null>(null)
  const [resumeIntakeTarget, setResumeIntakeTarget] = useState<RecruitmentCandidateApplication | null>(null)
  const [resumeIntakeTalentPoolOnly, setResumeIntakeTalentPoolOnly] = useState(false)
  const [candidateFormOpen, setCandidateFormOpen] = useState(() => new URLSearchParams(location.search).get('add') === '1')
  const [applicationQuickFilter, setApplicationQuickFilter] = useRecruitmentPreference<ApplicationQuickFilter>('applicationQuickFilter', 'all')
  const [applicationSearch, setApplicationSearch] = useRecruitmentPreference('applicationSearch', '')
  const [applicationPositionId, setApplicationPositionId] = useRecruitmentPreference('applicationPositionId', 0)
  const [applicationSource, setApplicationSource] = useRecruitmentPreference('applicationSource', '')
  const [applicationStage, setApplicationStage] = useRecruitmentPreference('applicationStage', '')
  const [applicationScoreBand, setApplicationScoreBand] = useRecruitmentPreference('applicationScoreBand', '')
  const [applicationEligibility, setApplicationEligibility] = useRecruitmentPreference('applicationEligibility', '')
  const [applicationSort, setApplicationSort] = useRecruitmentPreference('applicationSort', 'recent')
  const [batchInterviewOpen, setBatchInterviewOpen] = useState(false)
  const [batchInterviewApplicationIds, setBatchInterviewApplicationIds] = useRecruitmentPreference<number[]>('batchInterviewApplicationIds', [])
  const [talentPoolDraft, setTalentPoolDraft] = useState<RecruitmentCandidateApplication | null>(null)
  const [selectedRejectedApplicationIds, setSelectedRejectedApplicationIds] = useState<number[]>([])
  const routeQuery = new URLSearchParams(location.search)
  const requestedPostingId = Number(routeQuery.get('jobPostingId') || 0)
  const requestedPositionId = Number(routeQuery.get('positionId') || 0)
  const requestedUploadMode = routeQuery.get('upload')
  const closeCandidateForm = () => {
    setCandidateFormOpen(false)
    const params = new URLSearchParams(location.search)
    params.delete('add')
    params.delete('jobPostingId')
    const query = params.toString()
    navigate(`${location.pathname}${query ? `?${query}` : ''}`, { replace: true })
  }
  const closeResumeIntake = () => {
    setResumeIntakeMode(null)
    setResumeIntakeTarget(null)
    setResumeIntakeTalentPoolOnly(false)
    setAgenticResumePositionId(0); setAgenticResumePostingId(null)
    resumesAgent.cancel()
    const params = new URLSearchParams(location.search)
    if (!params.has('upload')) return
    params.delete('upload')
    const query = params.toString()
    navigate(`${location.pathname}${query ? `?${query}` : ''}`, { replace: true })
  }

  const loadRecords = useCallback(async (stillSafe: () => boolean = () => true) => {
    if (mode === 'interviews') {
      const [interviewRows, applicationRows] = await Promise.all([getInterviews(), canScheduleInterviews ? getApplications() : Promise.resolve(null)])
      if (!stillSafe()) return false
      setInterviews(initialClientId ? interviewRows.filter(row => row.clientId === initialClientId) : interviewRows)
      // Panel users must not depend on (or request) HR-only candidates/offers endpoints.
      if (applicationRows) setApplications(applicationRows)
      return
    }
    if (mode === 'interviewQueue') {
      const [rows, rounds] = await Promise.all([getApplications(), getInterviews()])
      if (!stillSafe()) return false
      setApplications(initialClientId ? rows.filter(row => row.clientId === initialClientId) : rows)
      setInterviews(rounds)
      setBatchInterviewApplicationIds(ids => ids.filter(id => rows.some(row => row.id === id && interviewReady(row, rounds))))
      return
    }
    const [candidateRows, allApplicationRows, allInterviewRows, allOfferRows] = await Promise.all([getCandidates('', '', initialClientId || undefined), getApplications(negotiationMode ? { negotiationOnly: true, clientId: initialClientId || undefined } : {}), getInterviews(), getOffers()])
    if (!stillSafe()) return false
    const applicationRows = initialClientId ? allApplicationRows.filter(row => row.clientId === initialClientId) : allApplicationRows
    const applicationIds = new Set(applicationRows.map(row => row.id))
    const interviewRows = initialClientId ? allInterviewRows.filter(row => applicationIds.has(row.applicationId)) : allInterviewRows
    const offerRows = initialClientId ? allOfferRows.filter(row => row.clientId === initialClientId) : allOfferRows
    setCandidates(negotiationMode ? candidateRows.filter(row => applicationRows.some(application => application.candidateId === row.id)) : candidateRows); setApplications(applicationRows); setInterviews(interviewRows); setOffers(offerRows)
  }, [initialClientId, mode, canScheduleInterviews, negotiationMode])
  const load = useCallback(async () => { await loadRecords() }, [loadRecords])
  useRecruitmentRefresh(initialClientId, async stillSafe => {
    const [, positionRows] = await Promise.all([loadRecords(stillSafe), mode === 'interviews' && !canScheduleInterviews ? Promise.resolve(null) : getRecruitmentOpenPositions(initialClientId)])
    if (!stillSafe()) return false
    if (positionRows) setPositions(positionRows)
  }, !candidateDraft && !detail && !interviewDraft && !feedbackInterview && !offerDraft && !conversionDraft && !profileDraft && !checklistDraft && !offerDocumentRelease && !offerDocumentBusy && resumeIntakeMode === null && !batchInterviewOpen && !candidateFormOpen)
  useEffect(() => {
    setAgenticDataReady(false)
    if (mode === 'interviews' && !canScheduleInterviews) { void load().finally(() => setAgenticDataReady(true)); return }
    let active = true
    void getClients(true).then(rows => { if (active) setClients(rows) })
    const contextLoad = Promise.all([getWorkLocations(), getEmployeeManagerUsers(), getRecruitmentOpenPositions(initialClientId)]).then(([locationRows, userRows, positionRows]) => {
      if (active) { setWorkLocations(locationRows); setPanelUsers(userRows); setPositions(positionRows) }
    })
    void Promise.all([contextLoad, load()]).finally(() => { if (active) setAgenticDataReady(true) })
    return () => { active = false }
  }, [initialClientId, load, mode, canScheduleInterviews])
  useEffect(() => {
    if (String(mode) !== 'applications' || !['single', 'bulk'].includes(requestedUploadMode || '')) return
    setResumeIntakeMode(requestedUploadMode as RecruitmentResumeIntakeMode)
  }, [mode, requestedUploadMode])

  const openCandidate = async (id: number, applicationId?: number | null) => {
    const [candidateDetail, documents] = await Promise.all([getCandidate(id), getEntityAttachments('CANDIDATE', id)])
    setDetail(candidateDetail); setCandidateAttachments(documents)
    setResumeApplicationId(applicationId ?? null)
    return candidateDetail
  }
  const viewApplicationResume = async (applicationId: number) => {
    const application = applications.find(row => row.id === applicationId) ?? detail?.applications.find(row => row.id === applicationId)
    if (!application) {
      const interview = interviews.find(row => row.applicationId === applicationId)
      if (!interview?.candidateId) return void notify('No candidate resume is linked to this interview.', 'warning')
      const candidate = await getCandidate(interview.candidateId)
      const resume = candidate?.resumes.find(row => row.isPrimary) ?? candidate?.resumes[0]
      if (resume?.attachmentPublicId) await openAttachmentWithTicket(resume.attachmentPublicId, 'Preview')
      else notify('No resume is attached to this candidate.', 'warning')
      return
    }
    if (application.resumeId && application.resumeAvailable === false) return void notify('Resume file was deleted from storage. Use Re-upload to attach its replacement.', 'warning')
    const candidateDetail = detail?.candidate.id === application.candidateId ? detail : await getCandidate(application.candidateId)
    const resumes = candidateDetail?.resumes ?? []
    const resume = resumes.find(row => row.id === application.resumeId)
      ?? resumes.find(row => row.isPrimary)
      ?? [...resumes].sort((left, right) => right.id - left.id)[0]
    if (!resume?.attachmentPublicId) return void notify('No resume is attached to this candidate.', 'warning')
    if (resume.attachmentAvailable === false) return void notify('Resume file was deleted from storage. Use Re-upload to attach its replacement.', 'warning')
    await openAttachmentWithTicket(resume.attachmentPublicId, 'Preview')
  }
  const openResumeReplacement = (application: RecruitmentCandidateApplication) => {
    setResumeIntakeTalentPoolOnly(false)
    setResumeIntakeTarget(application)
    setResumeIntakeMode('single')
  }
  const refreshDetail = async () => { if (detail?.candidate.id) await openCandidate(detail.candidate.id, resumeApplicationId) }
  const saveCandidateDraft = async () => {
    if (!candidateDraft) return
    const response = await saveCandidate(candidateDraft)
    if (!response.ok || !response.data) return
    setCandidateDraft(null); await load(); await openCandidate(response.data.id, resumeApplicationId)
  }
  const addApplication = async () => {
    const candidateId = applicationDraft.candidateId || detail?.candidate.id || 0
    const response = await createApplication({ ...applicationDraft, candidateId })
    if (!response.ok) return
    if (response.data?.pipelineWarning) notify(response.data.pipelineWarning, 'warning')
    setApplicationDraft({ candidateId: 0, positionId: 0, sourceType: 'Direct' }); await load(); await refreshDetail()
    if (response.data) applicationAgent.complete('Candidate application saved.', agenticApplicationContext(response.data))
  }
  const createStandaloneInterviewApplication = async (input: { fullName: string; email: string; phone: string; positionId: number }) => {
    const response = await postJson('/api/recruitment/interviews/direct-application', input, null as RecruitmentCandidateApplication | null)
    return response.ok ? response.data : null
  }
  const refreshInterviewData = async () => { await load(); await refreshDetail() }
  const selectApplicationAction = async (row: RecruitmentCandidateApplication, action: 'override' | 'pool') => {
    if (action === 'pool') return setTalentPoolDraft(row)
    const candidateDetail = detail?.candidate.id === row.candidateId ? detail : await getCandidate(row.candidateId)
    const score = candidateDetail?.scores.find(item => item.applicationId === row.id && item.isCurrent)
    if (!score) return void notify('Run ATS before overriding its score.', 'warning')
    setScoreOverrideDraft({ row: score, score: score.overrideScore ?? score.totalScore, reason: score.overrideReason || '' })
  }
  const moveToGlobalTalentPool = async () => {
    if (!talentPoolDraft) return
    const response = await moveApplicationCandidateToGlobalTalentPool(talentPoolDraft.id)
    if (!response.ok) return
    setTalentPoolDraft(null)
    await load()
  }
  const moveSelectedRejectedToGlobalTalentPool = async () => {
    if (bulkReturning || !selectedRejectedApplicationIds.length) return
    setBulkReturning(true); setBulkReturnError('')
    try {
      const response = await moveApplicationsToGlobalTalentPool(selectedRejectedApplicationIds)
      if (!response.ok) { setBulkReturnError(response.error || 'The selected candidates could not be moved.'); return }
      setSelectedRejectedApplicationIds([])
      await load()
      if (response.data?.failed) { setBulkReturnError(response.data.errors.join(' ') || `${response.data.failed} candidate(s) need review.`); return }
      if (response.data && response.data.moved > 0) { setAgenticReturnOpen(false); bulkReturnAgent.complete(`${response.data.moved} selected candidate(s) returned to the Global Talent Pool. Their application history is retained.`, { candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }, { suggestNext: false }) }
    } finally { setBulkReturning(false) }
  }
  const saveOfferDraft = async () => {
    if (!offerDraft) return
    const response = await saveOffer({ ...offerDraft, pipelineNegotiation: negotiationMode })
    if (!response.ok) return
    setOfferDraft(null); await load(); await refreshDetail()
    if (response.data) offersAgent.complete('Offer draft saved. Review and release it in the next step.', { applicationId: response.data.applicationId, candidateId: applications.find(row => row.id === response.data?.applicationId)?.candidateId, offerId: response.data.id })
  }
  const saveOfferStatusDraft = async () => {
    if (!offerStatusDraft?.reason.trim()) return
    const response = await updateOfferStatus(offerStatusDraft.row.id, offerStatusDraft.status, offerStatusDraft.reason)
    if (!response.ok) return
    setOfferStatusDraft(null); await load(); await refreshDetail()
  }
  const releaseOfferWithDocuments = async () => {
    if (!offerDocumentRelease || !releaseIntent || !offerDocuments.ready || offerDocumentBusy) return
    const compose = releaseSendsEmail ? offerComposer.capture() : null
    if (releaseSendsEmail && !compose) return
    setOfferDocumentBusy(true); setOfferDocumentAttempted(true); setOfferDocumentError('')
    try {
      const response = await updateOfferStatus(offerDocumentRelease.id, 'Pending Candidate', '', offerDocuments.documentRequests, compose, releaseIntent.requiresApproval)
      if (!response.ok) { setOfferDocumentError(response.error || 'Unable to release the offer. Retry with the same requested documents.'); return }
      if (response.data?.status === 'Pending Approval') notify(releaseSendsEmail
        ? 'Approval requirements changed. No email was sent. After approval, reopen Release and choose the email recipients and message.'
        : 'Offer submitted for approval. After approval, open Release to choose email recipients, message and requested documents.', 'info', { duration: 12 })
      setOfferDocumentRelease(null); await load(); await refreshDetail()
      releaseAgent.complete(response.data?.status === 'Pending Approval' ? 'Offer submitted for approval; candidate email is pending approval.' : 'Offer release saved.', { offerId: response.data?.id || offerDocumentRelease.id, applicationId: offerDocumentRelease.applicationId }, { suggestNext: response.data?.status !== 'Pending Approval' })
    } catch {
      setOfferDocumentError('The release could not be confirmed. Retry with the same requested documents.')
    } finally { setOfferDocumentBusy(false) }
  }
  const loadOfferDocuments = async (applicationId: number) => {
    const application = applications.find(row => row.id === applicationId)
    setCandidateAttachments(application ? await getEntityAttachments('CANDIDATE', application.candidateId) : [])
  }
  const completeChecklist = async () => {
    if (!checklistDraft) return
    const response = await completeCandidateChecklistItem(checklistDraft.item.applicationId, checklistDraft.item.id, checklistDraft.attachmentPublicId || null)
    if (!response.ok) return
    setChecklistDraft(null); await load(); await refreshDetail()
  }
  const startConversion = (application: RecruitmentCandidateApplication, snapshot = detail) => {
    const position = positions.find(row => row.id === application.positionId)
    const offer = snapshot?.offers.find(row => row.applicationId === application.id && row.status === 'Accepted')
    setConversionPreview(null)
    setConversionDraft({ applicationId: application.id, data: { ...conversion0, dateOfJoining: offer?.proposedJoiningDate?.slice(0, 10) || '', workEmail: snapshot?.candidate.email || application.candidateEmail || '', department: position?.department || '', designation: position?.positionTitle || application.positionTitle, annualCtc: offer?.offeredCtc || 0 } })
  }
  const saveConversion = async () => {
    if (!conversionDraft || conversionBusy) return
    if (!conversionPreview) {
      setConversionBusy(true)
      try { const response = await previewEmployeeConversion(conversionDraft.applicationId, conversionDraft.data); if (response.ok) setConversionPreview(response.data) }
      finally { setConversionBusy(false) }
      return
    }
    if (conversionPreview.identity.blockingReasons.length || (conversionPreview.identity.matchedEmployeeId && conversionDraft.data.existingEmployeeId !== conversionPreview.identity.matchedEmployeeId)) return
    setConversionBusy(true)
    let response
    try { response = await convertCandidateToEmployee(conversionDraft.applicationId, conversionDraft.data) } finally { setConversionBusy(false) }
    if (!response.ok || !response.data) return
    notify(`${response.data.employeeCode} employee profile created.`, 'success')
    setConversionDraft(null); await load(); await refreshDetail()
    onboardingAgent.complete(`${response.data.employeeCode} saved in Employee Master.`, { applicationId: conversionDraft.applicationId })
  }
  const patchConversion = (patch: Partial<ConvertCandidateToEmployeeRequest>) => { setConversionPreview(null); setConversionDraft(current => current ? ({ ...current, data: { ...current.data, ...patch } }) : current) }
  const saveProfileSections = async () => {
    if (!profileDraft || !detail?.candidate.id) return
    const response = await saveCandidateProfileSections(detail.candidate.id, profileDraft)
    if (!response.ok || !response.data) return
    setProfileDraft(null); setDetail(response.data); await load()
  }
  const saveScoreOverride = async () => {
    if (!scoreOverrideDraft) return
    const response = await overrideApplicationScore(scoreOverrideDraft.row.id, scoreOverrideDraft.score, scoreOverrideDraft.reason)
    if (!response.ok || !response.data) return
    const saved = response.data
    setScoreOverrideDraft(null)
    const review = await getJsonResult(`/api/recruitment/applications/${saved.applicationId}/eligibility-review`, null as EligibilityReviewContext | null, { loader: false, toast: false })
    setScoreOverrideNotice({ applicationId: saved.applicationId, cutoff: saved.shortlistThreshold ?? 60, review: review.ok ? review.data : null })
    await load(); await refreshDetail()
  }
  const currentScoreFor = (applicationId: number) => detail?.scores.find(row => row.applicationId === applicationId && row.isCurrent)
  const candidateFromDetail = detail?.candidate
  const intakeApplications = useMemo(() => applications.filter(row => row.applicationType === 'Application'), [applications])
  const candidateById = useMemo(() => new Map(candidates.map(row => [row.id, row])), [candidates])
  const editCandidate = async (candidateId: number) => {
    const candidate = candidateById.get(candidateId) ?? (await getCandidate(candidateId))?.candidate
    if (!candidate) return void notify('Candidate profile could not be loaded.', 'warning')
    setCandidateDraft({ ...candidate })
  }
  const applicationStages = useMemo(() => [...new Set(intakeApplications.map(row => row.currentStage).filter(Boolean))].sort(), [intakeApplications])
  const visibleApplications = useMemo(() => {
    const term = applicationSearch.trim().toLowerCase()
    const rows = intakeApplications.filter(row => {
      if (term && !`${row.candidateName} ${row.candidateEmail} ${row.candidatePhone} ${row.applicationCode} ${row.positionCode} ${row.positionTitle}`.toLowerCase().includes(term)) return false
      if (recordView !== 'Table' && (applicationPositionId && row.positionId !== applicationPositionId)) return false
      if (recordView !== 'Table' && (applicationSource === 'published' && !publicJobApplication(row))) return false
      if (recordView !== 'Table' && (applicationSource === 'manual' && publicJobApplication(row))) return false
      if (recordView !== 'Table' && (applicationStage && row.currentStage !== applicationStage)) return false
      if (recordView !== 'Table' && applicationEligibility && recruitmentEligibility(row).status !== applicationEligibility) return false
      if (recordView !== 'Table' && (applicationScoreBand === 'needs-score' && row.atsScore != null)) return false
      if (recordView !== 'Table' && applicationScoreBand && applicationScoreBand !== 'needs-score' && !recruitmentEligibility(row).showScore) return false
      if (recordView !== 'Table' && (applicationScoreBand === 'below-60' && !(row.atsScore != null && row.atsScore < 60))) return false
      if (recordView !== 'Table' && (applicationScoreBand === '60-79' && !(row.atsScore != null && row.atsScore >= 60 && row.atsScore < 80))) return false
      if (recordView !== 'Table' && (applicationScoreBand === '80-plus' && !(row.atsScore != null && row.atsScore >= 80))) return false
      if (recordView !== 'Table' && (applicationQuickFilter === 'new' && !newApplication(row))) return false
      if (recordView !== 'Table' && (applicationQuickFilter === 'needs-score' && row.atsScore != null)) return false
      if (recordView !== 'Table' && (applicationQuickFilter === 'scored' && row.atsScore == null)) return false
      if (recordView !== 'Table' && applicationQuickFilter === 'review' && recruitmentEligibility(row).status !== 'review') return false
      if (recordView !== 'Table' && applicationQuickFilter === 'ineligible' && recruitmentEligibility(row).status !== 'ineligible') return false
      if (recordView !== 'Table' && applicationQuickFilter === 'pipeline' && !isRecruitmentPipelineCandidate(row)) return false
      if (recordView !== 'Table' && (applicationQuickFilter === 'rejected' && !rejectedApplication(row))) return false
      return true
    })
    return rows.sort((left, right) => applicationSort === 'oldest'
      ? new Date(left.appliedAt).getTime() - new Date(right.appliedAt).getTime()
      : applicationSort === 'score'
        ? (recruitmentEligibility(right).showScore ? right.atsScore ?? -1 : -1) - (recruitmentEligibility(left).showScore ? left.atsScore ?? -1 : -1)
        : new Date(right.appliedAt).getTime() - new Date(left.appliedAt).getTime())
  }, [recordView, applicationPositionId, applicationQuickFilter, applicationEligibility, applicationScoreBand, applicationSearch, applicationSort, applicationSource, applicationStage, intakeApplications])
  const applicationMetrics: Array<{ key: ApplicationQuickFilter; label: string; count: number; tone: string }> = [
    { key: 'all', label: 'All', count: intakeApplications.length, tone: 'blue' },
    { key: 'new', label: 'New applications', count: intakeApplications.filter(newApplication).length, tone: 'green' },
    { key: 'needs-score', label: 'Needs ATS', count: intakeApplications.filter(row => row.atsScore == null).length, tone: 'orange' },
    { key: 'scored', label: 'ATS scored', count: intakeApplications.filter(row => row.atsScore != null).length, tone: 'purple' },
    { key: 'review', label: 'Needs review', count: intakeApplications.filter(row => recruitmentEligibility(row).status === 'review').length, tone: 'orange' },
    { key: 'ineligible', label: 'Not eligible', count: intakeApplications.filter(row => recruitmentEligibility(row).status === 'ineligible').length, tone: 'red' },
    { key: 'pipeline', label: 'In pipeline', count: intakeApplications.filter(isRecruitmentPipelineCandidate).length, tone: 'cyan' },
    { key: 'rejected', label: 'Rejected', count: intakeApplications.filter(rejectedApplication).length, tone: 'red' },
  ]
  const interviewReadyApplications = useMemo(() => applications.filter(row => interviewReady(row, interviews)), [applications, interviews])
  const selectedBatchApplications = useMemo(() => interviewReadyApplications.filter(row => batchInterviewApplicationIds.includes(row.id)), [batchInterviewApplicationIds, interviewReadyApplications])
  const selectedBatchPositionId = selectedBatchApplications[0]?.positionId || 0
  const candidateOptions = selectOptions(candidates.map(row => ({ value: row.id, label: `${row.candidateCode} - ${row.candidateName}` })), 'Select candidate', 0)
  const offerCandidate = candidates.find(candidate => candidate.id === applications.find(application => application.id === offerDraft?.applicationId)?.candidateId)
  const releaseApplication = applications.find(application => application.id === offerDocumentRelease?.applicationId)
  const releaseCandidate = candidates.find(candidate => candidate.id === releaseApplication?.candidateId)
  // Negotiation mode receives only pipeline-qualified applications from the API.
  const offerApplicationOptions = selectOptions(applications.map(row => ({ value: row.id, label: `${row.applicationCode} - ${row.candidateName} / ${row.positionTitle}` })), 'Select application', 0)
  const applicationOptions = selectOptions(applications.map(row => ({ value: row.id, label: `${row.applicationCode} - ${row.candidateName} / ${row.positionTitle}` })), 'Select application', 0)
  const positionOptions = selectOptions(positions.filter(row => !['Closed', 'Cancelled', 'Filled'].includes(row.status)).map(row => ({ value: row.id, label: `${row.positionCode} - ${row.positionTitle}` })), 'Select position', 0)
  const checklistDocumentOptions = checklistDraft ? candidateAttachments
    .filter(file => !checklistDraft.item.attachmentAttributeId || file.attachmentAttributeId === checklistDraft.item.attachmentAttributeId)
    .filter(file => !checklistDraft.item.requiresVerification || file.verificationStatus === 'Verified')
    .map(file => ({ value: file.publicId, label: `${file.originalFileName} · ${file.verificationStatus}` })) : []
  const offerDocumentOptions = candidateAttachments.filter(file => file.attributeCode === 'OFFER_LETTER').map(file => ({ value: file.publicId, label: `${file.originalFileName} · v${file.versionNumber}` }))

  // The agent only opens the native tools below. Their parser, validation, approval,
  // mail and save handlers remain the authority for every operation.
  const scopedApplications = applications.filter(row => row.clientId === initialClientId && row.applicationType === 'Application')
  const scopedPositions = positions.filter(row => row.clientId === initialClientId && !['Closed', 'Cancelled', 'Filled'].includes(row.status))
  const pickApplication = async (agent: Pick<ReturnType<typeof useRecruitmentAgenticTask>, 'choose'>, context: RecruitmentAgenticContext, rows: RecruitmentCandidateApplication[], title: string) => {
    const carried = agenticContextRow(rows, context.applicationId, context.clientId)
    if (carried) return carried
    if (!rows.length) throw new Error('No eligible candidate applications are available for this step. Review the preceding step or choose another candidate.')
    const chosen = await agent.choose({ title, choices: rows.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.applicationCode}`, description: `${row.positionTitle} · ${row.currentStage}` })) })
    return chosen == null ? undefined : rows.find(row => row.id === Number(chosen))
  }
  const resumesAgent = useRecruitmentAgenticTask({ id: 'resumes', clientId: initialClientId, enabled: mode === 'applications' && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      let position = agenticContextRow(scopedPositions, context.positionId, context.clientId)
      if (!position) {
        if (!scopedPositions.length) throw new Error('Create or approve an open position before uploading job applications.')
        const chosen = await resumesAgent.choose({ title: 'Which job are these resumes for?', choices: scopedPositions.map(row => ({ value: row.id, label: `${row.positionCode} · ${row.positionTitle}` })) })
        position = scopedPositions.find(row => row.id === Number(chosen))
      }
      if (!position) return
      const uploadMode = await resumesAgent.choose({ title: 'How many resumes would you like to review?', description: 'The existing parser and AI settings will prefill drafts. Review them before Final upload.', choices: [{ value: 'single', label: 'One resume' }, { value: 'bulk', label: 'Bulk resumes' }], initialValue: 'single' })
      if (uploadMode !== 'single' && uploadMode !== 'bulk') return
      setResumeIntakeTarget(null); setResumeIntakeTalentPoolOnly(false)
      setAgenticResumePositionId(position.id); setAgenticResumePostingId(position.id === context.positionId ? context.jobPostingId || null : null)
      setResumeIntakeMode(uploadMode)
    } })
  const applicationAgent = useRecruitmentAgenticTask({ id: 'application', clientId: initialClientId, enabled: mode === 'applications' && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const eligible = candidates.filter(row => row.clientId === initialClientId && canApplyCandidate(row))
      let candidate = agenticContextRow(eligible, context.candidateId, context.clientId)
      if (!candidate) {
        if (!eligible.length) throw new Error('No active candidate profile is available. Upload and review a resume first.')
        const chosen = await applicationAgent.choose({ title: 'Which candidate should be linked to a job?', choices: eligible.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.candidateCode}` })) })
        candidate = eligible.find(row => row.id === Number(chosen))
      }
      if (!candidate) return
      setApplicationDraft({ candidateId: candidate.id, positionId: agenticContextRow(scopedPositions, context.positionId, context.clientId)?.id || 0, sourceType: 'Direct' })
    } })
  const screeningAgent = useRecruitmentAgenticTask({ id: 'screening', clientId: initialClientId, enabled: mode === 'applications' && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const row = await pickApplication(screeningAgent, context, scopedApplications, 'Which application should we screen?')
      if (!row) return
      const action = await screeningAgent.choose({ title: `Screen ${row.candidateName}`, description: 'Review the native ATS evidence and eligibility. Existing scoring and review rules apply.', choices: [
        ...(canRunAts && canMoveApplication(row) && row.resumeId && row.resumeAvailable !== false ? [{ value: 'score', label: row.atsScore == null ? 'Run ATS, then review' : 'Re-run ATS, then review' }] : []),
        { value: 'review', label: 'Review current evidence', description: row.atsScore == null ? 'No ATS score is saved yet.' : `Saved ATS score: ${row.atsScore}` },
      ] })
      if (action == null) return
      if (action === 'score') { const response = await scoreApplication(row.id); if (!response.ok) throw new Error(response.error || 'ATS could not be confirmed. Review the application before retrying.'); await load() }
      const next = await openCandidate(row.candidateId, row.id)
      if (!next) throw new Error('Candidate evidence could not be loaded. Retry the review.')
      setAgenticReview({ kind: 'screening', candidateId: row.candidateId, applicationId: row.id })
    } })
  const interviewAgent = useRecruitmentAgenticTask({ id: 'interview', clientId: initialClientId, enabled: ['interviews', 'interviewQueue'].includes(mode) && canScheduleInterviews, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const existing = agenticContextRow(interviews, context.interviewId, context.clientId)
      if (existing && !['Completed', 'Cancelled', 'No Show'].includes(existing.status)) { setInterviewDraft({ applicationId: existing.applicationId, interview: existing }); return }
      const row = await pickApplication(interviewAgent, context, scopedApplications.filter(item => interviewReady(item, interviews)), 'Which ATS-qualified candidate should we schedule?')
      if (row) setInterviewDraft({ applicationId: row.id })
    } })
  const bulkInterviewAgent = useRecruitmentAgenticTask({ id: 'bulk-interviews', clientId: initialClientId, enabled: ['interviews', 'interviewQueue'].includes(mode) && canScheduleInterviews, ready: agenticDataReady,
    run: async context => {
      const eligible = scopedApplications.filter(row => interviewReady(row, interviews))
      const jobIds = [...new Set(eligible.map(row => row.positionId))]
      let target = jobIds.includes(context.positionId || 0) ? context.positionId : undefined
      if (!target) {
        if (!jobIds.length) throw new Error('No applications are ready for batch interview scheduling. Review ATS and the current interview stage first.')
        const selected = await bulkInterviewAgent.choose({ title: 'Which job needs batch interviews?', description: 'Choose the candidates in the existing selection grid, then review their slots and panel before scheduling.', choices: jobIds.map(id => ({ value: id, label: eligible.find(row => row.positionId === id)!.positionTitle })) })
        target = jobIds.find(id => id === Number(selected))
      }
      if (!target) return
      setBatchInterviewApplicationIds(previous => previous.filter(id => eligible.some(row => row.id === id && row.positionId === target)))
      setAgenticBatchPositionId(target)
    } })
  const bulkReturnAgent = useRecruitmentAgenticTask({ id: 'bulk-candidate-return', clientId: initialClientId, enabled: mode === 'applications' && canRunAts, ready: agenticDataReady,
    run: () => {
      if (!scopedApplications.some(row => rejectedApplication(row) && !row.isInGlobalTalentPool)) throw new Error('No rejected candidates are available to return to the Global Talent Pool.')
      setBulkReturnError(''); setAgenticReturnOpen(true)
    } })
  const feedbackAgent = useRecruitmentAgenticTask({ id: 'feedback', clientId: initialClientId, enabled: mode === 'interviews', ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = interviews.filter(row => row.clientId === context.clientId && !['Cancelled', 'No Show'].includes(row.status))
      let row = agenticContextRow(rows, context.interviewId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No interview is available for feedback. Schedule one first.')
        const chosen = await feedbackAgent.choose({ title: 'Which interview feedback would you like to review?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.roundCode}`, description: `${item.positionTitle} · ${item.status}` })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (row) setFeedbackInterview(row)
    } })
  const decisionAgent = useRecruitmentAgenticTask({ id: 'interview-decision', clientId: initialClientId, enabled: mode === 'interviews', ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = interviews.filter(row => row.clientId === context.clientId && row.canRecordDecision && !['Cancelled', 'No Show', 'Completed'].includes(row.status))
      let row = agenticContextRow(rows, context.interviewId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No interview is ready for your final decision. Review panel feedback and decision permissions first.')
        const chosen = await decisionAgent.choose({ title: 'Which interview needs your final decision?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.roundCode}`, description: item.positionTitle })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (!row) return
      const decision = await decisionAgent.choose({ title: `Decision for ${row.candidateName}`, description: 'Review the panel evidence in the existing interview editor before recording your decision.', choices: [{ value: 'Selected', label: 'Review for selection' }, { value: 'Rejected', label: 'Review for rejection' }] })
      if (decision === 'Selected' || decision === 'Rejected') setInterviewDraft({ applicationId: row.applicationId, interview: row, initialDecision: decision })
    } })
  const negotiationAgent = useRecruitmentAgenticTask({ id: 'negotiation', clientId: initialClientId, enabled: mode === 'offers' && negotiationMode && canManageOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const row = await pickApplication(negotiationAgent, context, scopedApplications, 'Which candidate terms would you like to review?')
      if (row) setAgenticNegotiationApplicationId(row.id)
    } })
  const offersAgent = useRecruitmentAgenticTask({ id: 'offers', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canManageOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const existing = agenticContextRow(offers.filter(row => row.status === 'Draft'), context.offerId, context.clientId)
      if (existing) { setOfferDraft({ ...existing }); await loadOfferDocuments(existing.applicationId); return }
      const row = await pickApplication(offersAgent, context, scopedApplications.filter(item => !['Rejected', 'Withdrawn', 'Joined'].includes(item.currentStage)), 'Who should receive this offer?')
      if (!row) return
      const candidate = candidates.find(item => item.id === row.candidateId)
      setOfferDraft({ applicationId: row.id, offeredCtc: candidate?.expectedCtc || 0, currency: 'INR', proposedJoiningDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), status: 'Draft' })
      await loadOfferDocuments(row.id)
    } })
  const releaseAgent = useRecruitmentAgenticTask({ id: 'offer-release', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canIssueOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = offers.filter(row => row.clientId === context.clientId && ['Draft', 'Approved'].includes(row.status))
      let row = agenticContextRow(rows, context.offerId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No draft or approved offer is ready for release.')
        const chosen = await releaseAgent.choose({ title: 'Which offer should we prepare for release?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.offerNumber}`, description: `${item.positionTitle} · ${item.status}` })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (!row) return
      if (!row.offerLetterAttachmentPublicId) {
        const action = await releaseAgent.choose({ title: 'Prepare the offer letter', description: 'Generate the letter with the existing configured offer template, then review it before release.', choices: [{ value: 'generate', label: 'Generate letter for review' }] })
        if (action !== 'generate') return
        const response = await generateOfferLetter(row.id)
        if (!response.ok) throw new Error(response.error || 'The letter could not be generated. Review the offer template and retry.')
        await load()
        const refreshed = (await getOffers()).find(item => item.id === row?.id && item.clientId === context.clientId)
        if (!refreshed?.offerLetterAttachmentPublicId) throw new Error('The generated letter is not available yet. Refresh this offer before release.')
        row = refreshed
      }
      setOfferDocumentRelease(row); setOfferDocumentAttempted(false); setOfferDocumentError('')
    } })
  const documentsAgent = useRecruitmentAgenticTask({ id: 'documents', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const row = await pickApplication(documentsAgent, context, scopedApplications, 'Whose documents should we review?')
      if (!row) return
      if (!await openCandidate(row.candidateId, row.id)) throw new Error('Candidate documents could not be loaded.')
      setAgenticReview({ kind: 'documents', candidateId: row.candidateId, applicationId: row.id })
    } })
  const finalOfferAgent = useRecruitmentAgenticTask({ id: 'final-offer', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canIssueOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = offers.filter(row => row.clientId === context.clientId && row.status === 'Accepted')
      let row = agenticContextRow(rows, context.offerId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No accepted offer is available for final offer review. Confirm candidate acceptance first.')
        const chosen = await finalOfferAgent.choose({ title: 'Which final offer should we review?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.offerNumber}`, description: `${item.positionTitle} · ${item.finalApprovalStatus || 'Not requested'}` })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (row) setAgenticFinalOffer(row)
    } })
  const onboardingAgent = useRecruitmentAgenticTask({ id: 'onboarding', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canConvertEmployees, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const accepted = new Set(offers.filter(row => row.clientId === context.clientId && row.status === 'Accepted').map(row => row.applicationId))
      const row = await pickApplication(onboardingAgent, context, scopedApplications.filter(item => accepted.has(item.id) && !item.joinedEmployeeId), 'Which accepted candidate should join Employee Master?')
      if (!row) return
      const next = await getCandidate(row.candidateId)
      if (!next) throw new Error('Candidate joining details could not be loaded.')
      startConversion(row, next)
    } })
  const onAgenticResumeCompleted = async (result: import('../types/payroll').RecruitmentResumeIntakeResult) => {
    await load()
    if (resumesAgent.active && result.imported > 0 && result.items.every(item => item.success)) {
      setResumeIntakeMode(null)
      resumesAgent.complete(`${result.imported} reviewed resume(s) saved.`, { ...agenticResumeReceiptContext(result, initialClientId), positionId: agenticResumePositionId || undefined })
    }
  }
  const onAgenticInterviewSaved = async (saved?: RecruitmentInterview) => {
    await refreshInterviewData()
    // Assigning an approver or linking an application also calls onSaved without
    // an interview receipt. Those updates are not a saved interview decision.
    if (!saved?.id) return
    const application = scopedApplications.find(row => row.id === (saved?.applicationId || interviewDraft?.applicationId || feedbackInterview?.applicationId))
    const patch = { ...(application ? agenticApplicationContext(application) : {}), interviewId: saved?.id || interviewDraft?.interview?.id || feedbackInterview?.id }
    if (decisionAgent.active && saved.status === 'Completed' && ['Selected', 'Rejected'].includes(saved.result)) decisionAgent.complete(`Interview decision saved: ${saved.result}.`, patch, { suggestNext: saved.result === 'Selected' })
    else if (interviewAgent.active) interviewAgent.complete('Interview schedule saved.', patch)
    else if (feedbackAgent.active) { setFeedbackInterview(null); feedbackAgent.complete('Panel feedback saved.', patch) }
  }
  const closeAgenticCandidate = () => {
    setDetail(null); setCandidateAttachments([]); setAgenticReview(null)
    screeningAgent.cancel(); documentsAgent.cancel()
  }
  const agenticReviewControls = agenticReview && detail?.candidate.id === agenticReview.candidateId ? <Alert showIcon type="info" message={agenticReview.kind === 'screening' ? 'Review ATS evidence and eligibility below' : 'Review uploaded documents and pre-onboarding requirements below'} description="Use the existing review and update controls. Returning to the agent records this review; it does not approve or bypass any requirement." action={<Button data-testid="agentic-talent-finish-review" onClick={async () => {
    const fresh = await getCandidate(agenticReview.candidateId)
    if (!fresh) return void notify('Unable to refresh the current candidate status.', 'error')
    const row = fresh.applications.find(item => item.id === agenticReview.applicationId && item.clientId === initialClientId)
    if (!row) return void notify('This application is no longer available in the selected client.', 'error')
    const remaining = fresh.checklist.filter(item => item.mandatory && item.status !== 'Completed').length
    const task = agenticReview.kind === 'screening' ? screeningAgent : documentsAgent
    setDetail(null); setAgenticReview(null)
    const eligible = recruitmentEligibility(row).isEligible && row.atsScore != null && row.atsScore >= (row.atsShortlistThreshold || 60)
    task.complete(agenticReview.kind === 'screening' ? `ATS evidence reviewed. Eligibility: ${row.eligibilityStatus || row.scoreStatus || 'Not yet verified'}.` : `Document review finished; ${remaining} mandatory checklist item(s) remain.`, agenticApplicationContext(row), { suggestNext: agenticReview.kind === 'screening' ? eligible : remaining === 0 })
  }}>Return to agent</Button>} /> : null

  const overrideFeedback = scoreOverrideNotice ? atsOverrideFeedback(scoreOverrideNotice.review, scoreOverrideNotice.cutoff) : null
  const overrideNotice = <Modal open={!!scoreOverrideNotice} title="ATS score override saved" footer={<Button onClick={() => setScoreOverrideNotice(null)}>Close</Button>} onCancel={() => setScoreOverrideNotice(null)}>
    {scoreOverrideNotice && overrideFeedback && <Alert showIcon type={overrideFeedback.type} message={overrideFeedback.text} action={overrideFeedback.reviewRequired ? <RecruitmentEligibilityReviewButton applicationId={scoreOverrideNotice.applicationId} onChanged={async () => { setScoreOverrideNotice(null); await load(); await refreshDetail() }} /> : undefined} />}
  </Modal>

  const applicationEditor = <RecruitmentEditorDrawer open={applicationDraft.candidateId > 0 || (!!detail && applicationDraft.positionId > 0)} eyebrow="Candidate application" title="Add application" description="Link the selected candidate to an open position and record its source." onClose={() => { setApplicationDraft({ candidateId: 0, positionId: 0, sourceType: 'Direct' }); applicationAgent.cancel() }} onSubmit={() => void addApplication()} submitText="Add application" width="min(640px, 96vw)"><Form layout="vertical"><Form.Item label="Candidate"><SearchSelect value={applicationDraft.candidateId || detail?.candidate.id || 0} onChange={value => setApplicationDraft({ ...applicationDraft, candidateId: Number(value) })} options={candidateOptions} /></Form.Item><Form.Item label="Open position"><SearchSelect value={applicationDraft.positionId} onChange={value => setApplicationDraft({ ...applicationDraft, positionId: Number(value) })} options={positionOptions} /></Form.Item><Form.Item label="Source"><Select value={applicationDraft.sourceType} onChange={value => setApplicationDraft({ ...applicationDraft, sourceType: value })} options={['Direct', 'Employee Referral', 'Consultant', 'Vendor', 'Job Portal'].map(value => ({ value, label: value }))} /></Form.Item></Form></RecruitmentEditorDrawer>
  const bulkReturnReview = <Modal title="Return selected candidates to Resume Bank" open={agenticReturnOpen} width="min(1000px,96vw)" confirmLoading={bulkReturning} closable={!bulkReturning} maskClosable={!bulkReturning} onCancel={() => { if (!bulkReturning) { setAgenticReturnOpen(false); bulkReturnAgent.cancel() } }} onOk={moveSelectedRejectedToGlobalTalentPool} okText={`Move selected (${selectedRejectedApplicationIds.length})`} okButtonProps={{ disabled: !selectedRejectedApplicationIds.length }}>
    <p>Select the rejected applications to move. Their job application and pipeline history remain linked.</p>
    {bulkReturnError && <Alert type="error" showIcon message={bulkReturnError} />}
    <DataTable rows={scopedApplications.filter(row => rejectedApplication(row) && !row.isInGlobalTalentPool)} columns={[{ key: 'candidateName', label: 'Candidate' }, { key: 'applicationCode', label: 'Application' }, { key: 'positionTitle', label: 'Job' }, { key: 'currentStage', label: 'Stage' }]} rowSelection={{ selectedRowKeys: selectedRejectedApplicationIds, onChange: keys => setSelectedRejectedApplicationIds(keys.map(Number).filter(id => scopedApplications.some(row => row.id === id && rejectedApplication(row) && !row.isInGlobalTalentPool))) }} />
  </Modal>
  const bulkInterviewSelection = <Modal title="Select candidates for batch interviews" open={agenticBatchPositionId > 0} width="min(1000px,96vw)" onCancel={() => { setAgenticBatchPositionId(0); bulkInterviewAgent.cancel() }} onOk={() => { if (selectedBatchApplications.length) { setAgenticBatchPositionId(0); setBatchInterviewOpen(true) } }} okText={`Review schedule (${selectedBatchApplications.length})`} okButtonProps={{ disabled: !selectedBatchApplications.length }}>
    <p>Select candidates for this job, then review their interview slots, destination, panel and invitations.</p>
    <DataTable rows={interviewReadyApplications.filter(row => row.positionId === agenticBatchPositionId)} columns={[{ key: 'candidateName', label: 'Candidate' }, { key: 'applicationCode', label: 'Application' }, { key: 'positionTitle', label: 'Job' }, { key: 'currentStage', label: 'Stage' }]} rowSelection={{ selectedRowKeys: batchInterviewApplicationIds, onChange: keys => setBatchInterviewApplicationIds(keys.map(Number).filter(id => interviewReadyApplications.some(row => row.id === id && row.positionId === agenticBatchPositionId))) }} />
  </Modal>

  const nativeOfferActions = (row: RecruitmentOffer) => <Space wrap>{canIssueOffers && <Button size="small" icon={<MailOutlined />} onClick={() => setOfferConversation({ clientId: row.clientId, sourceId: row.id, sourceType: 'Offer', candidateName: row.candidateName })}>Mailbox</Button>}<Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>{canManageOffers && row.status === 'Draft' && <Button size="small" onClick={() => { setOfferDraft({ ...row }); void loadOfferDocuments(row.applicationId) }}>Edit</Button>}{canIssueOffers && row.status === 'Draft' && <Button size="small" onClick={() => void generateOfferLetter(row.id).then(load)}>{row.offerLetterAttachmentPublicId ? 'Regenerate letter' : 'Generate letter'}</Button>}{row.offerLetterAttachmentPublicId && <OfferLetterPreview publicId={row.offerLetterAttachmentPublicId} title={`${row.candidateName} · ${row.offerNumber}`} label="View letter" />}<FinalOfferActions offer={row} reload={load} />{canIssueOffers && ['Draft', 'Approved'].includes(row.status) && <Button size="small" type="primary" disabled={!row.offerLetterAttachmentPublicId} title={!row.offerLetterAttachmentPublicId ? 'Generate or link the offer letter first.' : undefined} onClick={() => { setOfferDocumentRelease(row); setOfferDocumentAttempted(false); setOfferDocumentError('') }}>{row.status === 'Approved' ? 'Release' : negotiationMode ? 'Submit negotiated terms' : 'Submit / release'}</Button>}{(canIssueOffers || canCloseOffers) && ['Pending Candidate', 'Released', 'Negotiation'].includes(row.status) && <>{canIssueOffers && <Button size="small" type="primary" onClick={() => void updateOfferStatus(row.id, 'Accepted').then(load)}>Accept</Button>}{canCloseOffers && <Button size="small" danger onClick={() => setOfferStatusDraft({ row, status: 'Rejected', reason: '' })}>Reject</Button>}</>}{canManageOffers && ['Pending Candidate', 'Released'].includes(row.status) && <Button size="small" onClick={() => setOfferStatusDraft({ row, status: 'Negotiation', reason: '' })}>Negotiate</Button>}{canCloseOffers && ['Draft', 'Approved', 'Pending Candidate', 'Released', 'Negotiation'].includes(row.status) && <Button size="small" danger onClick={() => setOfferStatusDraft({ row, status: 'Withdrawn', reason: '' })}>Withdraw</Button>}<RecruitmentOfferDeleteAction target={{ sourceType: 'Offer', sourceId: row.id, clientId: row.clientId }} name={row.candidateName} reference={row.offerNumber} onDeleted={load} /></Space>

  const offerList = (rosterRows: JoiningRecord[] = [], loading = false) => <RecruitmentRecordList key={negotiationMode ? 'negotiation' : 'offers'} rows={allRecruitmentOffers(offers, rosterRows, initialClientId)} loading={loading} title={row => row.candidateName} subtitle={row => row.positionTitle}
      filters={[{ key: 'job', label: 'Job role', value: row => row.positionTitle }, { key: 'status', label: 'Status', value: row => row.status }, { key: 'approval', label: 'Final approval', value: row => row.finalApprovalStatus || '' }, { key: 'letter', label: 'Offer letter', value: row => row.sourceType === 'Roster' || row.offerLetterAttachmentPublicId ? 'Available' : 'Missing' }]}
      quickFilters={[{ key: 'draft', label: 'Draft', tone: 'orange', matches: row => row.status === 'Draft' }, { key: 'pending', label: 'Awaiting candidate', tone: 'blue', matches: row => ['Pending Candidate', 'Released'].includes(row.status) }, { key: 'negotiation', label: 'Negotiation', tone: 'purple', matches: row => row.status === 'Negotiation' }, { key: 'accepted', label: 'Accepted', tone: 'green', matches: row => row.status === 'Accepted' }, { key: 'closed', label: 'Rejected / withdrawn', tone: 'red', matches: row => ['Rejected', 'Withdrawn'].includes(row.status) }]} exportFileName="recruitment-offers" actions={row => row.nativeOffer ? nativeOfferActions(row.nativeOffer) : <Space wrap>{canIssueOffers && <Button size="small" icon={<MailOutlined />} onClick={() => setOfferConversation({ clientId: row.clientId, sourceId: row.sourceId, sourceType: row.sourceType, candidateName: row.candidateName })}>Mailbox</Button>}{canOpenEmployeeLists && <Button size="small" onClick={() => setRosterOpenRequest(value => value + 1)}>Open employee lists</Button>}<RecruitmentOfferDeleteAction target={row} name={row.candidateName} reference={row.offerNumber} onDeleted={load} /></Space>} columns={[
      { key: 'offerNumber', label: 'Offer' }, { key: 'sourceType', label: 'Offer source', value: row => row.sourceType === 'Roster' ? 'Employee list' : 'Pipeline' }, { key: 'candidateName', label: 'Candidate' }, { key: 'positionTitle', label: 'Position' }, { key: 'offerTemplateName', label: 'Template', render: row => row.offerTemplateName || '-' }, { key: 'offerLetter', label: 'Letter', render: row => <Tag color={row.sourceType === 'Roster' || row.offerLetterAttachmentPublicId ? 'green' : 'orange'}>{row.sourceType === 'Roster' ? 'Released' : row.offerLetterAttachmentPublicId ? 'Secured' : 'Missing'}</Tag> }, { key: 'offeredCtc', label: 'Annual CTC', value: row => row.offeredCtc > 0 ? row.offeredCtc : '', render: row => row.offeredCtc > 0 ? `${row.currency} ${Number(row.offeredCtc).toLocaleString('en-IN')} / year` : '-' }, { key: 'approvedBudgetAmount', label: 'Approved budget', render: row => row.approvedBudgetAmount > 0 ? `${row.currency} ${Number(row.approvedBudgetAmount).toLocaleString('en-IN')}` : '-' }, { key: 'variancePercent', label: 'Variance', render: row => row.stageOfferConfigurationId ? <Tag color={row.varianceExceeded ? 'red' : 'green'}>{Number(row.variancePercent).toFixed(2)}%</Tag> : '-' }, { key: 'approvalPolicy', label: 'Approval policy', render: row => row.sourceType === 'Roster' ? '-' : row.approvalPolicy || (row.stageOfferConfigurationId ? 'Pipeline direct' : 'Global') }, { key: 'proposedJoiningDate', label: 'Joining', render: row => new Date(row.proposedJoiningDate).toLocaleDateString('en-IN') }, { key: 'status', label: 'Status' }
    ]} />

  if (String(mode) === 'applications') return <div className="talent-workspace">
    {applicationEditor}
    {bulkReturnReview}
    <section className="candidate-applications-workspace" data-testid="candidate-applications-workspace">
      <PageHeaderPortal slot="recruitment-page-controls"><Space wrap>{recordView !== 'Table' && applicationQuickFilter === 'rejected' && <Popconfirm title="Move selected candidates to Global Talent Pool?" description="Their rejected applications and complete pipeline history will remain linked to the original jobs." okText="Move selected" disabled={!selectedRejectedApplicationIds.length} onConfirm={() => void moveSelectedRejectedToGlobalTalentPool()}><Button disabled={!selectedRejectedApplicationIds.length}>Move selected to Global Talent Pool ({selectedRejectedApplicationIds.length})</Button></Popconfirm>}<AddCandidateMenu onSelect={target => { setResumeIntakeTarget(null); setResumeIntakeTalentPoolOnly(target === 'talentPool'); setResumeIntakeMode('single') }} /><Button type="primary" icon={<UploadOutlined />} onClick={() => { setResumeIntakeTalentPoolOnly(false); setResumeIntakeMode('bulk') }}>Bulk candidate upload</Button></Space></PageHeaderPortal>
      <RecruitmentQuickFilters metrics={applicationMetrics} value={applicationQuickFilter} onChange={setApplicationQuickFilter} label="Application status filters" />
      <div className="candidate-applications-layout">
        <div className="candidate-applications-main">
          <div className="candidate-list-toolbar"><RecruitmentReportViewMenu /><RecruitmentFilterPanel count={[applicationPositionId, applicationSource, applicationStage, applicationScoreBand, applicationEligibility].filter(Boolean).length} onReset={() => { setApplicationPositionId(0); setApplicationSource(''); setApplicationStage(''); setApplicationScoreBand(''); setApplicationEligibility(''); setApplicationSearch(''); setApplicationQuickFilter('all') }}><label><span>Job role</span><Select allowClear showSearch optionFilterProp="label" value={applicationPositionId || undefined} onChange={value => setApplicationPositionId(Number(value || 0))} placeholder="All job roles" options={positions.map(row => ({ value: row.id, label: `${row.positionTitle} (${row.positionCode})` }))} /></label><label><span>Application source</span><Select allowClear value={applicationSource || undefined} onChange={value => setApplicationSource(value || '')} placeholder="All sources" options={[{ value: 'published', label: 'Published job link' }, { value: 'manual', label: 'Manual upload' }]} /></label><label><span>Pipeline stage</span><Select allowClear showSearch optionFilterProp="label" value={applicationStage || undefined} onChange={value => setApplicationStage(value || '')} placeholder="All stages" options={applicationStages.map(value => ({ value, label: value }))} /></label><label><span>Eligibility</span><Select aria-label="Application eligibility" allowClear value={applicationEligibility || undefined} onChange={value => setApplicationEligibility(value || '')} placeholder="All eligibility states" options={[{ value: 'eligible', label: 'Eligible' }, { value: 'ineligible', label: 'Not eligible' }, { value: 'review', label: 'Needs review' }, { value: 'pending', label: 'Not assessed' }]} /></label><label><span>ATS score</span><Select allowClear value={applicationScoreBand || undefined} onChange={value => setApplicationScoreBand(value || '')} placeholder="All ATS states" options={[{ value: 'needs-score', label: 'Needs scoring' }, { value: 'below-60', label: 'Below 60' }, { value: '60-79', label: '60–79' }, { value: '80-plus', label: '80 and above' }]} /></label></RecruitmentFilterPanel><Input allowClear prefix={<SearchOutlined />} value={applicationSearch} onChange={event => setApplicationSearch(event.target.value)} placeholder="Search candidates by name, ID, email, phone or job" /><span>Showing <b>{visibleApplications.length}</b> candidates</span><Select value={applicationSort} onChange={setApplicationSort} options={[{ value: 'recent', label: 'Created date: Recent first' }, { value: 'oldest', label: 'Created date: Oldest first' }, { value: 'score', label: 'ATS score: Highest first' }]} /></div>
          {recordView === 'Table' ? <DataTable fillHeight rows={visibleApplications} hideSearch emptyText="No applications have arrived through a published job link or manual upload for this client." exportFileName="candidate-applications" actions={row => <Space><RecruitmentApplicationDecisionAction application={row} enabled={canManageCandidates} onSaved={async () => { await load(); await refreshDetail() }} /><RecruitmentEligibilityReviewButton applicationId={row.id} disabled={!row.resumeId} onChanged={async () => { await load(); await refreshDetail() }} /><Button size="small" onClick={() => void openCandidate(row.candidateId, row.id)}>Profile</Button><Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.id)}>Resume</Button>{canMoveApplication(row) && <Button size="small" onClick={() => void scoreApplication(row.id).then(load)}>Score</Button>}<Button size="small" type="primary" disabled={!isRecruitmentPipelineCandidate(row)} title={!isRecruitmentPipelineCandidate(row) ? "Review eligibility and meet the ATS cutoff first" : undefined} onClick={() => navigate(`/recruitment/hiring-pipeline?positionId=${row.positionId}`)}>Open pipeline</Button>{canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="applications" recordId={row.id} title="Delete application permanently?" description="The application and ATS data are deleted; the candidate profile and resume are retained." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteApplication(row.id); if (!response.ok) throw new Error(response.error); if (response.ok) await load() }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete ${row.applicationCode}`} /></RecruitmentDeleteConfirm>}</Space>} columns={[
      { key: 'applicationCode', label: 'Application' }, { key: 'candidateName', label: 'Candidate' },
      { key: 'currentCtc', label: 'Current CTC (INR/year)', width: 190, value: row => candidateById.get(row.candidateId)?.currentCtc, render: row => <CandidateTermBadge candidate={candidateById.get(row.candidateId)} field="currentCtc" /> },
      { key: 'expectedCtc', label: 'Expected CTC (INR/year)', width: 190, value: row => candidateById.get(row.candidateId)?.expectedCtc, render: row => <CandidateTermBadge candidate={candidateById.get(row.candidateId)} field="expectedCtc" /> },
      { key: 'noticePeriodDays', label: 'Notice period (days)', width: 180, value: row => candidateById.get(row.candidateId)?.noticePeriodDays, render: row => <CandidateTermBadge candidate={candidateById.get(row.candidateId)} field="noticePeriodDays" /> },
      { key: 'positionTitle', label: 'Position', render: row => <><b>{row.positionTitle}</b><small>{row.positionCode}</small></> }, { key: 'clientName', label: 'Client' }, { key: 'sourceType', label: 'Application source', render: row => <Tag color={publicJobApplication(row) ? 'blue' : 'default'}>{publicJobApplication(row) ? 'Published job link' : `Manual · ${row.sourceType || 'Direct'}`}</Tag> }, { key: 'currentStage', label: 'Stage' }, { key: 'recruiterName', label: 'Recruiter' }, { key: 'eligibilityStatus', label: 'Eligibility', value: row => recruitmentEligibility(row).label, render: row => <RecruitmentEligibilityBadge row={row} /> }, { key: 'atsScore', label: 'ATS score', value: row => recruitmentEligibility(row).showScore ? row.atsScore ?? '' : recruitmentEligibility(row).label, render: row => <RecruitmentEligibilityBadge row={row} showScore /> }, { key: 'appliedAt', label: 'Applied', render: row => new Date(row.appliedAt).toLocaleDateString('en-IN') },
    ]} /> : <div className="candidate-application-list">{visibleApplications.map(row => {
            const candidate = candidateById.get(row.candidateId)
            const isPublic = publicJobApplication(row)
            const source = isPublic ? 'Published job link' : `Manual · ${row.sourceType || 'Direct'}`
            return <article key={row.id} className="candidate-application-card application-candidate-card" tabIndex={0} role="button" onClick={() => void openCandidate(row.candidateId, row.id)} onKeyDown={event => { if (event.key === 'Enter') void openCandidate(row.candidateId, row.id) }}>
              <Avatar size={38}>{initials(row.candidateName)}</Avatar>
              <div className="candidate-application-copy"><div className="candidate-card-title"><h3>{row.candidateName}</h3><Tag>{row.applicationCode}</Tag>{!row.candidateEmail && !row.candidatePhone && <Tag color="orange">Profile incomplete</Tag>}<RecruitmentEligibilityBadge row={row} showScore />{row.isInGlobalTalentPool && <Tag color="cyan">Global Talent Pool</Tag>}</div><p>{row.positionTitle} <span>({row.positionCode})</span></p>{row.atsJobStatus && row.atsJobStatus !== 'Completed' && <div style={{ whiteSpace: 'normal', marginBottom: 6 }}><Tag color={row.atsJobStatus === 'Failed' ? 'error' : 'processing'}>ATS {row.atsJobStatus === 'Retry' ? 'retry scheduled' : row.atsJobStatus.toLowerCase()}</Tag>{row.atsJobError && <small>{row.atsJobError}</small>}</div>}<div className="candidate-card-contact"><span><FileSearchOutlined /> {experienceLabel(row.candidateExperienceMonths ?? candidate?.totalExperienceMonths ?? 0)}</span><span><MailOutlined /> {row.candidateEmail || 'No email'}</span><span><PhoneOutlined /> {row.candidatePhone || 'No phone'}</span></div><details className="candidate-card-details" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><summary>More details</summary><RecruitmentEligibilityReasons row={row} /><Tag color={isPublic ? 'blue' : 'default'}>{source}</Tag><small>Applied {formatApiDateTime(row.appliedAt)} · {row.recruiterName || 'Recruiter not assigned'}</small></details></div>
              <RecruitmentCandidateTerms candidate={candidate} />
              <div className="candidate-card-actions" onClick={event => event.stopPropagation()}>
                <RecruitmentApplicationDecisionAction application={row} enabled={canManageCandidates} onSaved={async () => { await load(); await refreshDetail() }} /><RecruitmentEligibilityReviewButton applicationId={row.id} disabled={!row.resumeId} onChanged={async () => { await load(); await refreshDetail() }} />
                {rejectedApplication(row) && !row.isInGlobalTalentPool && <Checkbox checked={selectedRejectedApplicationIds.includes(row.id)} onChange={event => setSelectedRejectedApplicationIds(current => event.target.checked ? [...new Set([...current, row.id])] : current.filter(id => id !== row.id))}>Select</Checkbox>}
                <Tooltip title={`Recorded stage: ${row.currentStage || row.currentStatus}`}><Tag color={rejectedApplication(row) ? "red" : isRecruitmentPipelineCandidate(row) ? "green" : recruitmentEligibility(row).color}>{rejectedApplication(row) || isRecruitmentPipelineCandidate(row) ? row.currentStage || row.currentStatus : recruitmentEligibility(row).isEligible ? "ATS cutoff not met" : recruitmentEligibility(row).label}</Tag></Tooltip>
                {(canOverrideAts(row) || (session?.user.clientId == null && row.canMoveToGlobalTalentPool)) && <Select
                  className="candidate-next-action"
                  size="small"
                  placeholder="Next action"
                  value={undefined}
                  options={[
                    ...(canOverrideAts(row) && !rejectedApplication(row) && !row.currentStage.startsWith('Offer')
                      ? [{ value: 'override', label: 'Override ATS' }]
                      : []),
                    ...(session?.user.clientId == null && row.canMoveToGlobalTalentPool ? [{ value: 'pool', label: row.isInGlobalTalentPool ? 'In Global Talent Pool' : 'Move to Global Talent Pool', disabled: row.isInGlobalTalentPool }] : []),
                  ]}
                  onChange={(action: 'override' | 'pool') => void selectApplicationAction(row, action)}
                />}
                <Space wrap><Button size="small" icon={<EditOutlined />} onClick={() => void editCandidate(row.candidateId)}>Edit</Button>{row.resumeId && row.resumeAvailable !== false ? <Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.id)}>Resume</Button> : <><Tag color="red">{row.resumeId ? 'Resume deleted' : 'No resume'}</Tag><Button size="small" icon={<UploadOutlined />} onClick={() => openResumeReplacement(row)}>Re-upload</Button></>}{canMoveApplication(row) && (!row.autoRunAts || row.atsScore == null) && <Tooltip title={row.resumeId && row.resumeAvailable !== false ? row.autoRunAts ? 'Auto ATS is pending; run it now as a fallback' : 'Calculate or refresh ATS evidence' : 'Re-upload the resume before ATS scoring'}><Button size="small" disabled={!row.resumeId || row.resumeAvailable === false} icon={<RobotOutlined />} onClick={() => void scoreApplication(row.id).then(load)}>{row.autoRunAts ? 'Run ATS now' : 'Run ATS'}</Button></Tooltip>}<Button size="small" type="primary" icon={<BranchesOutlined />} disabled={!isRecruitmentPipelineCandidate(row)} title={!isRecruitmentPipelineCandidate(row) ? "Review eligibility and meet the ATS cutoff first" : undefined} onClick={() => navigate(`/recruitment/hiring-pipeline?clientId=${row.clientId}&positionId=${row.positionId}&flow=candidates`)}>Pipeline</Button>{canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="applications" recordId={row.id} title="Delete application permanently?" description="The application and ATS data are deleted; the candidate profile and resume are retained." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteApplication(row.id); if (!response.ok) throw new Error(response.error); if (response.ok) await load() }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete ${row.applicationCode}`} /></RecruitmentDeleteConfirm>}</Space>
              </div>
            </article>
          })}{!visibleApplications.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No applications match these filters." />}</div>}
        </div>

      </div>
    </section>
    <Drawer className="candidate-profile-drawer candidate-application-detail" open={!!detail} onClose={closeAgenticCandidate} width="min(1040px, 96vw)" title={candidateFromDetail ? `${candidateFromDetail.candidateName} · Candidate profile` : 'Candidate profile'}>{candidateFromDetail && <div className="candidate-360">{agenticReviewControls}
      <div className="candidate-detail-hero"><Avatar size={58}>{initials(candidateFromDetail.candidateName)}</Avatar><div><h2>{candidateFromDetail.candidateName}</h2><p>{candidateFromDetail.currentTitle || detail.applications[0]?.positionTitle || 'Candidate'}</p></div><Space wrap><Tag>{candidateFromDetail.candidateCode}</Tag><Tag color={candidateFromDetail.consentStatus === 'Granted' ? 'green' : 'orange'}>{candidateFromDetail.consentStatus} consent</Tag></Space></div>
      <Card size="small" title="Compensation & availability"><RecruitmentCandidateTerms candidate={candidateFromDetail} /></Card>
      <Card size="small" title="Personal details"><div className="candidate-facts">{[['Email', candidateFromDetail.email || '-'], ['Phone', candidateFromDetail.phone || '-'], ['Location', candidateFromDetail.currentLocation || '-'], ['Experience', experienceLabel(candidateFromDetail.totalExperienceMonths)], ['Qualification', candidateFromDetail.highestQualification || '-'], ['Current company', candidateFromDetail.currentCompany || '-']].map(([label, value]) => <article key={label}><span>{label}</span><b>{value}</b></article>)}</div></Card>
      <Card size="small" title="Hiring pipeline"><div className="candidate-hiring-timeline">{detail.applications.map(row => <article key={row.id}>
        <i aria-hidden="true" />
        <div className="candidate-hiring-copy">
          <strong>{row.positionTitle}</strong>
          <span className="candidate-hiring-meta">{row.applicationCode} · {row.currentStage}</span>
          <small>Applied {formatApiDateTime(row.appliedAt)}</small>
          <RecruitmentEligibilityBadge row={row} showScore showReason />
        </div>
        <div className="candidate-hiring-actions">
          <CandidateTrackingPreview applicationId={row.id} />
          <RecruitmentNegotiationAction applicationId={row.id} onSaved={refreshInterviewData} />
          {row.atsScore == null && canMoveApplication(row) && <Button size="small" icon={<RobotOutlined />} disabled={!row.resumeId || row.resumeAvailable === false} onClick={() => void scoreApplication(row.id).then(async () => { await load(); await refreshDetail() })}>Run ATS now</Button>}
          <Button size="small" type="primary" onClick={() => navigate(`/recruitment/hiring-pipeline?clientId=${row.clientId}&positionId=${row.positionId}&flow=candidates`)}>Open pipeline</Button>
        </div>
      </article>)}</div></Card>
      <RecruitmentAtsScoreDetails onReviewed={async () => { await load(); await refreshDetail() }} scores={detail.scores} applications={detail.applications} />
      <Card size="small" title="Interview feedback & decisions"><DataTable rows={detail.interviews} emptyText="No interviews recorded." actions={row => <Space wrap><Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>{canScheduleInterviews && !['Completed', 'Cancelled', 'No Show'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row })}>Update</Button>}<Button size="small" type="primary" onClick={() => setFeedbackInterview(row)}>{row.status === 'Completed' || (row.submittedPanelUserIds || []).length > 0 ? 'View feedback' : 'Panel feedback'}</Button></Space>} columns={[{ key: 'roundCode', label: 'Round' }, { key: 'scheduledStart', label: 'Schedule', render: row => new Date(row.scheduledStart).toLocaleString('en-IN') }, { key: 'status', label: 'Status', render: row => <Tag color={row.status === 'Completed' ? 'green' : 'blue'}>{row.status}</Tag> }, { key: 'result', label: 'Decision' }, { key: 'overallScore', label: 'Score', render: row => `${Number(row.overallScore || 0).toFixed(1)} / 100` }]} /></Card>
      <Card size="small" title="Offers"><DataTable rows={detail.offers} emptyText="No offer recorded." actions={row => row.offerLetterAttachmentPublicId ? <OfferLetterPreview publicId={row.offerLetterAttachmentPublicId} title={`${row.candidateName} · ${row.offerNumber}`} /> : null} columns={[{ key: 'offerNumber', label: 'Offer' }, { key: 'positionTitle', label: 'Position' }, { key: 'offeredCtc', label: 'CTC', render: row => `${row.currency} ${Number(row.offeredCtc).toLocaleString('en-IN')}` }, { key: 'proposedJoiningDate', label: 'Joining', render: row => new Date(row.proposedJoiningDate).toLocaleDateString('en-IN') }, { key: 'status', label: 'Status', render: row => <Tag color={row.status === 'Accepted' ? 'green' : row.status === 'Rejected' ? 'red' : 'blue'}>{row.status}</Tag> }]} /></Card>
      <EntityAttachmentPanel entityType="CANDIDATE" entityId={candidateFromDetail.id} clientId={initialClientId || candidateFromDetail.clientId} moduleCode="RECRUITMENT" formCodes={['CANDIDATE_APPLICATION', 'EMPLOYEE_REFERRAL', 'PRE_ONBOARDING']} title="Candidate documents" uploadOverride={(configuration: AttachmentFieldConfiguration, draft: EntityAttachmentDraft, onProgress) => !draft.file ? Promise.resolve({ ok: false, error: 'Select a file.' }) : configuration.attributeCode === 'RESUME' ? uploadCandidateResume(candidateFromDetail.id, configuration.id, draft.file, { ...draft, applicationId: resumeApplicationId }, onProgress) : uploadEntityAttachment(configuration.id, 'CANDIDATE', candidateFromDetail.id, draft.file, draft, onProgress)} onChanged={() => void refreshDetail()} />
      <Card size="small" title="Activity timeline"><div className="candidate-activity">{detail.activity.map(item => <article key={`${item.moduleCode}-${item.id}`}><i /><div><b>{item.eventTitle}</b><p>{item.eventSummary}</p><small>{new Date(item.occurredAt).toLocaleString('en-IN')} · {item.actorName || 'System'}</small></div></article>)}{!detail.activity.length && <p>No activity recorded.</p>}</div></Card>
    </div>}</Drawer>
    {overrideNotice}
    <Modal open={!!scoreOverrideDraft} title="Override ATS score" onCancel={() => setScoreOverrideDraft(null)} onOk={() => void saveScoreOverride()} okButtonProps={{ disabled: !scoreOverrideDraft?.reason.trim() }}>{scoreOverrideDraft && <Form layout="vertical"><Alert type="info" showIcon message="Score override changes only the ATS score. Use Review eligibility to verify mandatory requirements or approve individual eligibility exceptions." /><Form.Item label="Calculated score"><InputNumber value={scoreOverrideDraft.row.totalScore} disabled /></Form.Item><Form.Item label="Override score" required><InputNumber min={0} max={100} precision={2} value={scoreOverrideDraft.score} onChange={score => setScoreOverrideDraft({ ...scoreOverrideDraft, score: Number(score || 0) })} /></Form.Item><Form.Item label="Reason" required><Input.TextArea value={scoreOverrideDraft.reason} onChange={event => setScoreOverrideDraft({ ...scoreOverrideDraft, reason: event.target.value })} placeholder="Document the business reason for this manual override." /></Form.Item></Form>}</Modal>
    <Modal open={!!talentPoolDraft} title="Move to Global Talent Pool?" onCancel={() => setTalentPoolDraft(null)} onOk={() => void moveToGlobalTalentPool()} okText="Move candidate">
      {talentPoolDraft && <p><b>{talentPoolDraft.candidateName}</b> will be available in the Global Talent Pool. This application and its pipeline history will remain linked to the current job.</p>}
    </Modal>
    <CandidateEditorDrawer draft={candidateDraft} clients={clients} onChange={setCandidateDraft} onClose={() => setCandidateDraft(null)} onSubmit={() => void saveCandidateDraft()} />
    {candidateFormOpen && <RecruitmentInternalCandidateForm open clientId={initialClientId} initialPostingId={requestedPostingId} onClose={closeCandidateForm} onCompleted={load} />}
    <RecruitmentResumeIntake open={resumeIntakeMode !== null} initialMode={resumeIntakeMode || 'single'} initialClientId={resumeIntakeTarget?.clientId ?? initialClientId} initialPositionId={resumeIntakeTarget?.positionId ?? (agenticResumePositionId || requestedPositionId)} initialJobPostingId={resumeIntakeTarget?.jobPostingId ?? agenticResumePostingId ?? (requestedPostingId || null)} talentPoolOnly={resumeIntakeTalentPoolOnly} onClose={closeResumeIntake} onCompleted={onAgenticResumeCompleted} onEditCandidate={editCandidate} title={resumeIntakeTarget ? `Re-upload resume · ${resumeIntakeTarget.candidateName}` : resumeIntakeTalentPoolOnly ? 'Global Talent Pool intake' : resumeIntakeMode === 'bulk' ? 'Bulk candidate upload' : 'Add candidate application'} description={resumeIntakeTarget ? 'Preview the replacement, correct parsed details if required, then upload. The deleted resume reference will be replaced.' : resumeIntakeTalentPoolOnly ? 'Preview and edit parsed details first; final upload stores the resume in the Global Talent Pool.' : 'Preview and edit parsed candidate details first. Final upload creates the candidate/application and stores the resume.'} />
    {interviewDraft && <RecruitmentInterviewEditor mode="schedule" open applications={applications} positions={positions} panelUsers={panelUsers} standalone={Boolean(interviewDraft.standalone)} onCreateStandaloneApplication={createStandaloneInterviewApplication} interview={interviewDraft.interview} initialDecision={interviewDraft.initialDecision} initialApplicationId={interviewDraft.applicationId} initialStartNow={Boolean(interviewDraft.startNow)} onClose={() => { setInterviewDraft(null); interviewAgent.cancel(); decisionAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
    {feedbackInterview && <RecruitmentInterviewEditor mode="feedback" open applications={applications} panelUsers={panelUsers} interview={feedbackInterview} readOnly={feedbackInterview.status === 'Completed'} onClose={() => { setFeedbackInterview(null); feedbackAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
  </div>

  return <div className="talent-workspace">
    {bulkInterviewSelection}
    {bulkReturnReview}
    {agenticNegotiationApplicationId > 0 && <RecruitmentNegotiationAction key={'agentic-negotiation:' + agenticNegotiationApplicationId} applicationId={agenticNegotiationApplicationId} openRequest={1} hideTrigger onClose={() => { setAgenticNegotiationApplicationId(0); negotiationAgent.cancel() }} onSaved={async outcome => {
      await refreshInterviewData()
      const row = scopedApplications.find(item => item.id === agenticNegotiationApplicationId)
      setAgenticNegotiationApplicationId(0)
      negotiationAgent.complete(outcome === 'rejected' ? 'Candidate rejected through the existing negotiation workflow.' : outcome === 'confirmed' ? 'Candidate terms confirmed through the existing negotiation workflow.' : 'Candidate terms saved; agreement is not yet confirmed.', row ? agenticApplicationContext(row) : undefined, { suggestNext: outcome === 'confirmed' })
    }} />}
    <Modal open={!!agenticFinalOffer} title={agenticFinalOffer ? `${agenticFinalOffer.candidateName} · Final offer` : 'Final offer'} onCancel={() => { setAgenticFinalOffer(null); finalOfferAgent.cancel() }} footer={<Button onClick={async () => {
      if (!agenticFinalOffer) return
      const fresh = (await getOffers()).find(row => row.id === agenticFinalOffer.id && row.clientId === initialClientId)
      if (!fresh) return void notify('This offer could not be refreshed. Review it before continuing.', 'error')
      setAgenticFinalOffer(null)
      finalOfferAgent.complete(`Final offer reviewed. Approval: ${fresh.finalApprovalStatus || 'Not requested'}${fresh.finalOfferLetterAttachmentPublicId ? '; signed letter available.' : '; signed letter pending.'}`, { offerId: fresh.id, applicationId: fresh.applicationId }, { suggestNext: !!fresh.finalOfferLetterAttachmentPublicId && fresh.finalApprovalStatus === 'Approved' })
    }}>Return to agent</Button>}>
      {agenticFinalOffer && <Space direction="vertical" style={{ width: '100%' }}>
        <Alert showIcon type="info" message={`Final approval: ${agenticFinalOffer.finalApprovalStatus || 'Not requested'}`} description="Use the existing final-offer approval controls below. A pending approval remains pending when you return to the agent." />
        <FinalOfferActions offer={agenticFinalOffer} reload={async () => {
          await load()
          const fresh = (await getOffers()).find(row => row.id === agenticFinalOffer.id && row.clientId === initialClientId)
          if (fresh) setAgenticFinalOffer(fresh)
        }} />
        {!agenticFinalOffer.canRequestFinalOffer && !agenticFinalOffer.finalApprovalWorkflowInstanceId && <Alert showIcon type="warning" message="Final offer request is not available at the current stage." description="Review the job MoM, signatures and approval configuration through Hiring journey & MoM." />}
      </Space>}
    </Modal>
    {(mode === 'offers' && !negotiationMode || mode === 'candidates' && new URLSearchParams(location.search).get('pool') === 'client') && <RecruitmentDocumentRosterLauncher clientId={initialClientId} onChanged={load} openRequest={rosterOpenRequest} />}
    {mode === 'candidates' && (new URLSearchParams(location.search).get('pool') === 'client' ? <>
      <RecruitmentRecordList emptyText={initialClientId ? "No candidate profiles for this client." : "Select a client to view its candidate profiles."} hiddenCardColumns={["candidateCode"]} rows={candidates.filter(row => initialClientId > 0 && row.clientId === initialClientId)} title={row => row.candidateName} subtitle={row => row.candidateCode} filters={[{ key: 'status', label: 'Status', value: row => row.profileStatus }, { key: 'source', label: 'Source', value: row => row.sourceType || '' }]} exportFileName="client-candidate-profiles" actions={row => <Space wrap><Button size="small" onClick={() => void openCandidate(row.id)}>View profile</Button>{canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="candidates" recordId={row.id} reference={row.candidateName} title="Delete this candidate?" onConfirm={async () => { const response = await deleteCandidate(row.id); if (!response.ok) throw new Error(response.error); await load() }}><Button danger size="small" icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}</Space>} columns={[
        { key: 'candidateCode', label: 'Candidate code' }, { key: 'candidateName', label: 'Candidate' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }, { key: 'profileStatus', label: 'Status' },
      ]} />

    </> : <RecruitmentGlobalTalentPool clientId={initialClientId} initialPositionId={requestedPositionId} onViewCandidate={async id => { await openCandidate(id) }} onChanged={load} activeTab={new URLSearchParams(location.search).get('pool') === 'matches' ? 'matches' : new URLSearchParams(location.search).get('pool') === 'selected' ? 'selected' : 'resumes'} />)}

    {mode === 'interviewQueue' && <section className="interview-operations-workspace">
      <PageHeaderPortal slot="recruitment-page-controls"><Space wrap><NewInterviewMenu onSelect={(startNow) => setInterviewDraft({ applicationId: 0, standalone: true, startNow })} /><Button type="primary" icon={<CalendarOutlined />} disabled={!selectedBatchApplications.length} onClick={() => setBatchInterviewOpen(true)}>Schedule selected ({selectedBatchApplications.length})</Button></Space></PageHeaderPortal>
      <RecruitmentRecordList rows={interviewReadyApplications} title={row => row.candidateName} subtitle={row => row.positionTitle} exportFileName="interview-queue"
        hiddenCardColumns={['interviewRounds']}
        cardExtra={row => <RecruitmentInterviewRounds applicationId={row.id} onChanged={() => void refreshInterviewData()} onSchedule={canScheduleInterviews ? () => setInterviewDraft({ applicationId: row.id }) : undefined} />}
        emptyText="No ATS-qualified candidates match these filters." selectionGroup={row => row.positionId}
        filters={[{ key: 'job', label: 'Job role', value: row => row.positionTitle }, { key: 'stage', label: 'Candidate stage', value: row => row.currentStage }, { key: 'recruiter', label: 'Recruiter', value: row => row.recruiterName || '' }]}
        quickFilters={[{ key: 'selected', label: 'Selected to schedule', tone: 'purple', matches: row => batchInterviewApplicationIds.includes(row.id) }, { key: 'interview', label: 'Interview stage', tone: 'blue', matches: row => /interview/i.test(row.currentStage) }]}
        selection={row => <Checkbox aria-label={`Select ${row.candidateName}`} checked={batchInterviewApplicationIds.includes(row.id)} disabled={Boolean(selectedBatchPositionId && row.positionId !== selectedBatchPositionId)} onChange={event => setBatchInterviewApplicationIds(current => event.target.checked ? [...new Set([...current, row.id])] : current.filter(id => id !== row.id))}>Select</Checkbox>}
        rowSelection={{ preserveSelectedRowKeys: true, selectedRowKeys: batchInterviewApplicationIds, onChange: keys => { const ids = keys.map(Number); if (new Set(interviewReadyApplications.filter(row => ids.includes(row.id)).map(row => row.positionId)).size > 1) { notify('Choose one job or select one candidate before selecting all.', 'warning'); return }; setBatchInterviewApplicationIds(ids) }, getCheckboxProps: row => ({ disabled: Boolean(selectedBatchPositionId && row.positionId !== selectedBatchPositionId) }) }}
        columns={[
          { key: 'candidateName', label: 'Candidate' }, { key: 'positionTitle', label: 'Job' }, { key: 'applicationCode', label: 'Application' }, { key: 'positionCode', label: 'Job reference' },
          { key: 'atsScore', label: 'ATS', render: row => <RecruitmentEligibilityBadge row={row} showScore showReason /> },
          { key: 'currentStage', label: 'Candidate stage', render: row => <Tag color={/interview/i.test(row.currentStage) ? 'blue' : 'purple'}>{row.currentStage}</Tag> },
          { key: 'interviewRounds', label: 'Interview rounds', render: row => <RecruitmentInterviewRounds applicationId={row.id} onChanged={() => void refreshInterviewData()} onSchedule={canScheduleInterviews ? () => setInterviewDraft({ applicationId: row.id }) : undefined} /> },
        ]}
      />
    </section>}
    {mode === 'interviews' && <section className="interview-operations-workspace">
      {internalInterviewsEnabled && <InternalInterviewDashboard />}
      {canScheduleInterviews && <PageHeaderPortal slot="recruitment-page-controls"><NewInterviewMenu onSelect={(startNow) => setInterviewDraft({ applicationId: 0, standalone: true, startNow })} /></PageHeaderPortal>}
      <RecruitmentRecordList rows={interviews} title={row => row.candidateName} subtitle={row => row.positionTitle}
        filters={[{ key: 'job', label: 'Job role', value: row => row.positionTitle }, { key: 'status', label: 'Status', value: row => row.status }, { key: 'result', label: 'Result', value: row => row.result }, { key: 'mode', label: 'Interview mode', value: row => row.mode }]}
        quickFilters={[{ key: 'scheduled', label: 'Scheduled', tone: 'blue', matches: row => ['Scheduled', 'Rescheduled'].includes(row.status) }, { key: 'completed', label: 'Completed', tone: 'green', matches: row => row.status === 'Completed' }, { key: 'feedback', label: 'Feedback pending', tone: 'orange', matches: row => !['Cancelled', 'No Show'].includes(row.status) && (row.panelFeedbackStatus || []).some(member => !member.submitted) }, { key: 'attention', label: 'Cancelled / no show', tone: 'red', matches: row => ['Cancelled', 'No Show'].includes(row.status) }]} emptyText="No interviews match this status." exportFileName="recruitment-interviews" actions={row => <Space wrap>
        {internalInterviewsEnabled && <Button size="small" onClick={() => navigate(`/recruitment/interview-session/${row.id}`)}>Internal session</Button>}
        <Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>
        {canScheduleInterviews && !['Completed', 'Cancelled', 'No Show'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row })}>Update</Button>}
        {canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Tooltip title={row.locationOrLink ? 'Email the candidate and selected panel' : 'Add a meeting link or location first'}><Button size="small" icon={<MailOutlined />} disabled={!row.locationOrLink} onClick={() => void sendInterviewInvite(row.id)}>Send invite</Button></Tooltip>}
        {canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'No Show', result: 'No Show' } })}>No show</Button>}
        {canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" danger onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'Cancelled', result: 'Pending' } })}>Cancel</Button>}
        <Button size="small" type="primary" onClick={() => setFeedbackInterview(row)}>{row.status === 'Completed' || (row.submittedPanelUserIds || []).length > 0 ? 'View feedback' : 'Panel feedback'}</Button>
        {row.status === 'Completed' && row.result === 'Selected' && row.applicationId > 0 && <RecruitmentPanelMomAction applicationId={row.applicationId} />}
        {row.canRecordDecision && <Button size="small" type="primary" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row, initialDecision: 'Selected' })}>Select</Button>}
        {row.canRecordDecision && <Button size="small" danger onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row, initialDecision: 'Rejected' })}>Reject</Button>}
        {canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="interviews" recordId={row.id} title="Delete this interview?" description="Panel feedback and safe interview documents will also be removed. This cannot be undone." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteInterview(row.id); if (!response.ok) throw new Error(response.error); if (response.ok) await load() }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete interview ${row.roundCode}`} /></RecruitmentDeleteConfirm>}
      </Space>} columns={[
        { key: 'candidateName', label: 'Candidate', width: 210, wrap: true },
        { key: 'positionTitle', label: 'Position', width: 220, wrap: true },
        { key: 'roundCode', label: 'Round', width: 220, wrap: true },
        { key: 'panelFeedbackStatus', label: 'Panel feedback', width: 240, wrap: true, render: row => <Space direction="vertical">{(row.panelFeedbackStatus || []).map(member => <span key={member.userId}>{member.displayName} <Tag color={member.submitted ? 'green' : 'orange'}>{member.submitted ? 'Submitted' : 'Pending'}</Tag></span>)}</Space> },
        { key: 'scheduledStart', label: 'Schedule', render: row => <><b>{new Date(row.scheduledStart).toLocaleDateString('en-IN')}</b><small>{new Date(row.scheduledStart).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} - {new Date(row.scheduledEnd).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</small></> },
        { key: 'mode', label: 'Mode' },
        { key: 'locationOrLink', label: 'Link / location', width: 210, wrap: true, render: row => /^https?:\/\//i.test(row.locationOrLink || '') ? <Button size="small" type="link" href={row.locationOrLink} target="_blank" rel="noreferrer">Open link</Button> : row.locationOrLink || '-' },
        { key: 'status', label: 'Status', render: row => <Tag color={['Scheduled', 'Rescheduled'].includes(row.status) ? 'blue' : row.status === 'Completed' ? 'green' : 'red'}>{row.status}</Tag> },
        { key: 'result', label: 'Result' },
        { key: 'decisionApproverName', label: 'Decision approver', width: 180, wrap: true, render: row => row.decisionApproverName || 'HR / scheduling team' },
      ]} />
    </section>}
    {mode === 'offers' && <>
      <PageHeaderPortal slot="recruitment-page-controls"><div className="talent-toolbar right">{!negotiationMode && <RecruitmentImportedJourneys clientId={initialClientId} onCompleted={load} />}{session?.user.clientId == null && session?.user.roles.includes('super_admin') && <FinalOfferSettings clients={clients} initialClientId={initialClientId} reload={load} />}{canManageOffers && !negotiationMode && <Button type="primary" icon={<PlusOutlined />} onClick={() => { setCandidateAttachments([]); setOfferDraft({ applicationId: 0, offeredCtc: 0, currency: 'INR', proposedJoiningDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), status: 'Draft' }) }}>Create offer</Button>}</div></PageHeaderPortal>
      {negotiationMode ? <Tabs className="negotiation-list-tabs" items={[
        { key: 'candidates', label: 'Candidate terms', children: <RecruitmentRecordList rows={applications} title={row => row.candidateName} subtitle={row => row.positionTitle} exportFileName="candidate-negotiation" filters={[{ key: 'job', label: 'Job', value: row => row.positionTitle }]} actions={row => <RecruitmentNegotiationAction applicationId={row.id} onSaved={refreshInterviewData} />} columns={[{ key: 'candidateName', label: 'Candidate' }, { key: 'positionTitle', label: 'Job' }, { key: 'currentStage', label: 'Stage' }]} /> },
        { key: 'offers', label: 'Offers & approvals', children: offerList() },
      ]} /> : <RecruitmentOfferJoiningWorkspace key={`joining:${initialClientId}`} clientId={initialClientId} offers={offerList} offerCount={offers.length} onChanged={load} onOpenMailbox={canIssueOffers ? row => setOfferConversation({ clientId: row.clientId, sourceId: row.sourceType === 'Roster' ? row.rosterRowId || row.sourceId : row.offerId, sourceType: row.sourceType, candidateName: row.candidateName }) : undefined} canAccept={!!session && (session.user.clientId == null && session.user.roles.includes('super_admin') || session.user.permissions.some(permission => ['recruitment.manage', 'settings.manage', 'recruitment.offer.issue'].includes(permission)))} />}
    </>}

    <CandidateEditorDrawer draft={candidateDraft} clients={clients} onChange={setCandidateDraft} onClose={() => setCandidateDraft(null)} onSubmit={() => void saveCandidateDraft()} />

    {applicationEditor}
    {overrideNotice}
    <Modal open={!!scoreOverrideDraft} title="Override ATS score" onCancel={() => setScoreOverrideDraft(null)} onOk={() => void saveScoreOverride()} okButtonProps={{ disabled: !scoreOverrideDraft?.reason.trim() }}>{scoreOverrideDraft && <Form layout="vertical"><Alert type="info" showIcon message="Score override changes only the ATS score. Use Review eligibility to verify mandatory requirements or approve individual eligibility exceptions." /><Form.Item label="Calculated score"><InputNumber value={scoreOverrideDraft.row.totalScore} disabled /></Form.Item><Form.Item label="Override score" required><InputNumber min={0} max={100} precision={2} value={scoreOverrideDraft.score} onChange={score => setScoreOverrideDraft({ ...scoreOverrideDraft, score: Number(score || 0) })} /></Form.Item><Form.Item label="Reason" required><Input.TextArea value={scoreOverrideDraft.reason} onChange={event => setScoreOverrideDraft({ ...scoreOverrideDraft, reason: event.target.value })} placeholder="Document the business reason for this manual override." /></Form.Item></Form>}</Modal>

    <RecruitmentEditorDrawer open={!!profileDraft} eyebrow="Candidate profile" title="Experience, education & certifications" description="Keep the detailed profile sections together in one candidate record." onClose={() => setProfileDraft(null)} onSubmit={() => void saveProfileSections()} submitText="Save profile" width="min(1000px, 96vw)">{profileDraft && <CandidateProfileFields profileDraft={profileDraft} setProfileDraft={setProfileDraft} candidateId={detail?.candidate.id || 0} />}</RecruitmentEditorDrawer>

    <Modal open={!!checklistDraft} title="Complete pre-onboarding item" onCancel={() => setChecklistDraft(null)} onOk={() => void completeChecklist()} okButtonProps={{ disabled: !!checklistDraft?.item.attachmentAttributeId && !checklistDraft.attachmentPublicId }}>{checklistDraft && <Form layout="vertical">
      <Form.Item label="Checklist item"><Input value={checklistDraft.item.checklistName} disabled /></Form.Item>
      {checklistDraft.item.attachmentAttributeId ? <Form.Item label="Candidate document" required help={checklistDraft.item.requiresVerification ? 'Only a verified document of the configured type can complete this item.' : 'The document remains managed by the global attachment system.'}><Select value={checklistDraft.attachmentPublicId || undefined} onChange={attachmentPublicId => setChecklistDraft({ ...checklistDraft, attachmentPublicId })} placeholder="Select uploaded document" options={checklistDocumentOptions} /></Form.Item> : <p>No document is required for this checklist item.</p>}
      {!!checklistDraft.item.attachmentAttributeId && !checklistDocumentOptions.length && <p>Upload the configured document in Candidate documents first.</p>}
    </Form>}</Modal>

    <RecruitmentEditorDrawer open={!!conversionDraft} eyebrow="Candidate conversion" title="Create employee" description="Review joining and organization details before creating the employee master record." onClose={() => { if (!conversionBusy) { setConversionDraft(null); onboardingAgent.cancel() } }} submitLoading={conversionBusy} submitDisabled={!!conversionPreview && (!!conversionPreview.identity.blockingReasons.length || (!!conversionPreview.identity.matchedEmployeeId && conversionDraft?.data.existingEmployeeId !== conversionPreview.identity.matchedEmployeeId))} onSubmit={() => void saveConversion()} submitText={conversionBusy ? "Checking..." : conversionPreview ? "Confirm joining" : "Review transfer"} width="min(820px, 96vw)">{conversionDraft && <Form layout="vertical" className="talent-form-grid">
      {conversionPreview && <div style={{ gridColumn: '1 / -1' }}><Alert showIcon type={conversionPreview.identity.blockingReasons.length ? 'error' : conversionPreview.identity.matchedEmployeeId ? 'warning' : 'success'} message={conversionPreview.identity.blockingReasons.join(' ') || (conversionPreview.identity.matchedEmployeeId ? 'Existing employee match: ' + conversionPreview.identity.matchedEmployeeCode + ' / ' + conversionPreview.identity.matchedEmployeeName : 'No existing employee match')} description="Existing filled values are preserved. Only blank mapped fields are filled. Required fields unavailable in the candidate form remain in Missing information." />
        {conversionPreview.identity.matchedEmployeeId && !conversionPreview.identity.blockingReasons.length && conversionDraft.data.existingEmployeeId !== conversionPreview.identity.matchedEmployeeId && <Button onClick={() => patchConversion({ existingEmployeeId: conversionPreview.identity.matchedEmployeeId, employeeCode: conversionPreview.identity.matchedEmployeeCode || '' })}>Link existing employee</Button>}
        {conversionDraft.data.existingEmployeeId && <Button onClick={() => patchConversion({ existingEmployeeId: null })}>Clear existing employee link</Button>}
        <DataTable rows={[...conversionPreview.identity.changes, ...conversionPreview.customFields].map((field, index) => ({ ...field, id: index }))} columns={[{ key: 'label', label: 'Field' }, { key: 'oldValue', label: 'Existing value' }, { key: 'newValue', label: 'Candidate value' }, { key: 'result', label: 'Transfer', value: row => row.oldValue ? 'Keep existing' : 'Fill blank' }]} exportFileName="employee-transfer-review" emptyText="No mapped values to review." />
      </div>}
      <Form.Item label="Employee code" required><Input value={conversionDraft.data.employeeCode} onChange={event => patchConversion({ employeeCode: event.target.value })} /></Form.Item>
      <Form.Item label="Date of joining" required><Input type="date" value={conversionDraft.data.dateOfJoining} onChange={event => patchConversion({ dateOfJoining: event.target.value })} /></Form.Item>
      <Form.Item label="Work email"><Input value={conversionDraft.data.workEmail} onChange={event => patchConversion({ workEmail: event.target.value })} /></Form.Item>
      <Form.Item label="Gender"><Select value={conversionDraft.data.gender || undefined} onChange={gender => patchConversion({ gender })} options={['Male', 'Female', 'Other'].map(value => ({ value, label: value }))} allowClear /></Form.Item>
      <Form.Item label="Department"><Input value={conversionDraft.data.department} onChange={event => patchConversion({ department: event.target.value })} /></Form.Item>
      <Form.Item label="Designation"><Input value={conversionDraft.data.designation} onChange={event => patchConversion({ designation: event.target.value })} /></Form.Item>
      <Form.Item label="Grade"><Input value={conversionDraft.data.grade} onChange={event => patchConversion({ grade: event.target.value })} /></Form.Item>
      <Form.Item label="Work location"><SearchSelect value={conversionDraft.data.workLocationId} onChange={value => patchConversion({ workLocationId: Number(value) })} options={selectOptions(workLocations.filter(row => row.clientId === candidateFromDetail?.clientId && row.isActive).map(row => ({ value: row.id, label: `${row.name} - ${row.city}` })), 'Select work location', 0)} /></Form.Item>
      <Form.Item label="Annual CTC"><InputNumber min={0} value={conversionDraft.data.annualCtc} onChange={value => patchConversion({ annualCtc: Number(value || 0) })} /></Form.Item>
      <Form.Item label="Portal access"><Checkbox checked={conversionDraft.data.portalAccess} onChange={event => patchConversion({ portalAccess: event.target.checked })}>Enable the employee portal-access flag for onboarding</Checkbox></Form.Item>
    </Form>}</RecruitmentEditorDrawer>

    <Drawer className="candidate-profile-drawer" open={!!detail} onClose={closeAgenticCandidate} width="min(1180px, 96vw)" title={candidateFromDetail ? `${candidateFromDetail.candidateCode} - ${candidateFromDetail.candidateName}` : 'Talent profile'}>{candidateFromDetail && <div className="candidate-360">{agenticReviewControls}
      <div className="candidate-hero"><div><h2>{candidateFromDetail.candidateName}</h2><p>{candidateFromDetail.currentTitle || 'Candidate'} · {candidateFromDetail.currentCompany || 'Independent'}</p></div><Space wrap><Tag>{candidateFromDetail.profileStatus}</Tag><Tag color={candidateFromDetail.consentStatus === 'Granted' ? 'green' : candidateFromDetail.consentStatus === 'Revoked' ? 'red' : 'orange'}>{candidateFromDetail.consentStatus} consent</Tag>{candidateFromDetail.employeeCode && <Tag color="green">Employee {candidateFromDetail.employeeCode}</Tag>}<Button onClick={() => setCandidateDraft({ ...candidateFromDetail })}>Edit summary</Button><Button onClick={() => setProfileDraft({ experience: detail.experience.map(row => ({ ...row })), education: detail.education.map(row => ({ ...row })), certifications: detail.certifications.map(row => ({ ...row })) })}>Profile details</Button>{canApplyCandidate(candidateFromDetail) && <Button type="primary" onClick={() => setApplicationDraft({ candidateId: candidateFromDetail.id, positionId: 0, sourceType: 'Direct' })}>Add application</Button>}{canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="candidates" recordId={candidateFromDetail.id} title="Delete this candidate permanently?" description="Joined, workflow-linked and business-history records are protected." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteCandidate(candidateFromDetail.id); if (!response.ok) throw new Error(response.error); if (response.ok) { setDetail(null); await load() } }}><Button danger icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}</Space></div>
      <div className="candidate-facts">{[['Email', candidateFromDetail.email || '-'], ['Phone', candidateFromDetail.phone || '-'], ['Location', candidateFromDetail.currentLocation || '-'], ['Experience', `${Math.floor(candidateFromDetail.totalExperienceMonths / 12)}y ${candidateFromDetail.totalExperienceMonths % 12}m`], ['Notice', candidateTermText(candidateFromDetail.noticePeriodDays, 'noticePeriodDays')], ['Qualification', candidateFromDetail.highestQualification || '-']].map(([label, value]) => <article key={label}><span>{label}</span><b>{value}</b></article>)}</div>
      <div className="candidate-profile-grid"><Card size="small" title="Experience">{detail.experience.map(row => <article key={row.id}><b>{row.jobTitle || '-'}</b><span>{row.employer || '-'} · {row.startDate?.slice(0, 7) || '-'} to {row.isCurrent ? 'Present' : row.endDate?.slice(0, 7) || '-'}</span></article>)}{!detail.experience.length && <p>No experience details.</p>}</Card><Card size="small" title="Education">{detail.education.map(row => <article key={row.id}><b>{row.qualification || '-'}</b><span>{row.institution || '-'} · {row.completionYear || '-'}</span></article>)}{!detail.education.length && <p>No education details.</p>}</Card><Card size="small" title="Certifications">{detail.certifications.map(row => <article key={row.id}><b>{row.certificationName}</b><span>{row.issuer || '-'} · {row.credentialId || 'No credential ID'}</span></article>)}{!detail.certifications.length && <p>No certifications.</p>}</Card></div>
      <Card size="small" title="Applications and ATS"><DataTable rows={detail.applications} actions={row => { const score = currentScoreFor(row.id); return <Space wrap><Button size="small" type="primary" disabled={!isRecruitmentPipelineCandidate(row)} title={!isRecruitmentPipelineCandidate(row) ? "Review eligibility and meet the ATS cutoff first" : undefined} onClick={() => navigate(`/recruitment/hiring-pipeline?positionId=${row.positionId}`)}>Open pipeline</Button>{score && canMoveApplication(row) && <Button size="small" onClick={() => setScoreOverrideDraft({ row: score, score: score.overrideScore ?? score.totalScore, reason: score.overrideReason || '' })}>Override score</Button>}{row.currentStage === 'Offer Accepted' && !row.joinedEmployeeId && <Button size="small" type="primary" onClick={() => startConversion(row)}>Create employee</Button>}{canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="applications" recordId={row.id} title="Delete this application permanently?" description="The application and ATS data are deleted; the candidate profile and resume are retained." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteApplication(row.id); if (!response.ok) throw new Error(response.error); if (response.ok) { await load(); await refreshDetail() } }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete ${row.applicationCode}`} /></RecruitmentDeleteConfirm>}</Space> }} columns={[{ key: 'applicationCode', label: 'Application' }, { key: 'positionTitle', label: 'Position' }, { key: 'currentStage', label: 'Stage' }, { key: 'eligibilityStatus', label: 'Eligibility', value: row => recruitmentEligibility(row).label, render: row => <RecruitmentEligibilityBadge row={row} /> }, { key: 'atsScore', label: 'ATS', render: row => <RecruitmentEligibilityBadge row={row} showScore /> }]} /></Card>
      <RecruitmentAtsScoreDetails onReviewed={async () => { await load(); await refreshDetail() }} scores={detail.scores} applications={detail.applications} onOverride={row => setScoreOverrideDraft({ row, score: row.overrideScore ?? row.totalScore, reason: row.overrideReason || '' })} />
      <Card size="small" title="Interview history"><DataTable rows={detail.interviews} actions={row => <Space wrap><Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>{canScheduleInterviews && !['Completed', 'Cancelled', 'No Show'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row })}>Update</Button>}{canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'No Show', result: 'No Show' } })}>No show</Button>}{canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" danger onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'Cancelled', result: 'Pending' } })}>Cancel</Button>}<Button size="small" type="primary" onClick={() => setFeedbackInterview(row)}>{row.status === 'Completed' || (row.submittedPanelUserIds || []).length > 0 ? 'View feedback' : 'Panel feedback'}</Button>{canDeleteRecruitmentData && <RecruitmentDeleteConfirm kind="interviews" recordId={row.id} title="Delete this interview?" description="Panel feedback and safe interview documents will also be removed." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteInterview(row.id); if (!response.ok) throw new Error(response.error); if (response.ok) { await load(); await refreshDetail() } }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete interview ${row.roundCode}`} /></RecruitmentDeleteConfirm>}</Space>} columns={[{ key: 'roundCode', label: 'Round' }, { key: 'interviewType', label: 'Type' }, { key: 'scheduledStart', label: 'Schedule', render: row => new Date(row.scheduledStart).toLocaleString('en-IN') }, { key: 'status', label: 'Status' }, { key: 'result', label: 'Result' }, { key: 'overallScore', label: 'Panel average' }]} /></Card>
      <Card size="small" title="Negotiation & MoM"><Space wrap>{detail.applications.map(application => <div key={application.id}><b>{application.positionTitle}</b> <RecruitmentNegotiationAction applicationId={application.id} onSaved={refreshInterviewData} /></div>)}</Space></Card><Card size="small" title="Offer history"><DataTable rows={detail.offers} actions={row => <RecruitmentOfferDeleteAction target={{ sourceType: 'Offer', sourceId: row.id, clientId: row.clientId }} name={row.candidateName} reference={row.offerNumber} onDeleted={async () => { await load(); await refreshDetail() }} />} columns={[{ key: 'offerNumber', label: 'Offer' }, { key: 'positionTitle', label: 'Position' }, { key: 'offeredCtc', label: 'CTC', render: row => `${row.currency} ${Number(row.offeredCtc).toLocaleString('en-IN')}` }, { key: 'proposedJoiningDate', label: 'Joining', render: row => new Date(row.proposedJoiningDate).toLocaleDateString('en-IN') }, { key: 'status', label: 'Status' }]} /></Card>
      <Card size="small" title="Resume parsing"><DataTable rows={detail.resumes} columns={[{ key: 'originalFileName', label: 'Resume' }, { key: 'versionNumber', label: 'Version' }, { key: 'isPrimary', label: 'Primary', render: row => row.isPrimary ? 'Yes' : 'No' }, { key: 'parsingStatus', label: 'Parsing status', render: row => <Tag color={row.parsingStatus === 'Parsed' ? 'green' : row.parsingStatus === 'Failed' ? 'red' : 'orange'}>{row.parsingStatus}</Tag> }, { key: 'parserName', label: 'Parser' }, { key: 'parserVersion', label: 'Parser version' }, { key: 'detectedExperience', label: 'Detected experience', render: row => row.parseFacts?.totalExperienceMonths == null ? '-' : `${Math.floor(row.parseFacts.totalExperienceMonths / 12)}y ${row.parseFacts.totalExperienceMonths % 12}m` }, { key: 'parsingError', label: 'Review note', render: row => row.parsingError || '-' }, { key: 'createdAt', label: 'Uploaded', render: row => new Date(row.createdAt).toLocaleString('en-IN') }]} /></Card>
      <EntityAttachmentPanel entityType="CANDIDATE" entityId={candidateFromDetail.id} clientId={initialClientId || candidateFromDetail.clientId} moduleCode="RECRUITMENT" formCodes={['CANDIDATE_APPLICATION', 'EMPLOYEE_REFERRAL', 'PRE_ONBOARDING']} title="Candidate documents" uploadOverride={(configuration: AttachmentFieldConfiguration, draft: EntityAttachmentDraft, onProgress) => !draft.file ? Promise.resolve({ ok: false, error: 'Select a file.' }) : configuration.attributeCode === 'RESUME' ? uploadCandidateResume(candidateFromDetail.id, configuration.id, draft.file, { ...draft, applicationId: resumeApplicationId }, onProgress) : uploadEntityAttachment(configuration.id, 'CANDIDATE', candidateFromDetail.id, draft.file, draft, onProgress)} onChanged={() => void refreshDetail()} />
      <Card size="small" title="Skills extracted from resume"><div className="candidate-skills">{detail.skills.map(skill => <Tag key={`${skill.id}-${skill.skillName}`}>{skill.skillName} · {Math.round(skill.confidence * 100)}%</Tag>)}{!detail.skills.length && <p>No skills extracted yet. Upload a supported resume.</p>}</div></Card>
      <Card size="small" title="Pre-onboarding checklist"><div className="candidate-checklist">{detail.checklist.map(item => <article key={item.id}><div><b>{item.checklistName}</b><span>{item.stage} · {item.mandatory ? 'Mandatory' : 'Optional'}{item.dueDate ? ` · Due ${new Date(item.dueDate).toLocaleDateString('en-IN')}` : ''}{item.requiresVerification ? ' · Verified document required' : ''}</span></div><Space><Tag color={item.status === 'Completed' ? 'green' : 'orange'}>{item.status}</Tag>{item.status !== 'Completed' && <Button size="small" type="primary" onClick={() => setChecklistDraft({ item, attachmentPublicId: '' })}>Complete</Button>}</Space></article>)}{!detail.checklist.length && <p>No checklist snapshot for this candidate.</p>}</div></Card>
      <Card size="small" title="Person activity timeline"><div className="candidate-activity">{detail.activity.map(item => <article key={`${item.moduleCode}-${item.id}`}><i /><div><b>{item.eventTitle}</b><p>{item.eventSummary}</p><small>{new Date(item.occurredAt).toLocaleString('en-IN')} · {item.actorName || 'System'} · {item.moduleCode}</small></div></article>)}{!detail.activity.length && <p>No activity recorded.</p>}</div></Card>
    </div>}</Drawer>

    <RecruitmentResumeIntake
      open={resumeIntakeMode !== null}
      initialMode={resumeIntakeMode || 'single'}
      initialClientId={initialClientId}
      initialPositionId={agenticResumePositionId || requestedPositionId}
      initialJobPostingId={agenticResumePostingId ?? (requestedPostingId || null)}
      onClose={closeResumeIntake}
      onCompleted={onAgenticResumeCompleted}
      onEditCandidate={editCandidate}
    />

    {interviewDraft && <RecruitmentInterviewEditor mode="schedule" open applications={applications} positions={positions} panelUsers={panelUsers} standalone={Boolean(interviewDraft.standalone || interviewDraft.interview?.isStandalone)} initialStartNow={Boolean(interviewDraft.startNow)} onCreateStandaloneApplication={createStandaloneInterviewApplication} interview={interviewDraft.interview} initialDecision={interviewDraft.initialDecision} initialApplicationId={interviewDraft.applicationId} onClose={() => { setInterviewDraft(null); interviewAgent.cancel(); decisionAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
    {batchInterviewOpen && <RecruitmentBatchInterviewEditor open applications={selectedBatchApplications} panelUsers={panelUsers} onClose={() => { setBatchInterviewOpen(false); setBatchInterviewApplicationIds([]); bulkInterviewAgent.cancel() }} onSaved={async result => { await refreshInterviewData(); if (result?.scheduled && !result.failed) bulkInterviewAgent.complete(`${result.scheduled} interview(s) scheduled; ${result.invited} invitation(s) sent.`, { candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }) }} />}
    {feedbackInterview && <RecruitmentInterviewEditor mode="feedback" open applications={applications} panelUsers={panelUsers} interview={feedbackInterview} readOnly={feedbackInterview.status === 'Completed'} onClose={() => { setFeedbackInterview(null); feedbackAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
    <RecruitmentEditorDrawer open={!!offerDraft} eyebrow="Candidate offer" title={negotiationMode ? 'Record negotiated terms' : offerDraft?.id ? 'Edit offer' : 'Create offer'} description={negotiationMode ? 'Record the agreed annual CTC before panel MoM signing and HR approval.' : 'Maintain the compensation, joining date and secured offer-letter reference.'} onClose={() => { setOfferDraft(null); if (!detail) setCandidateAttachments([]); offersAgent.cancel() }} onSubmit={() => void saveOfferDraft()} submitText={negotiationMode ? 'Save negotiated terms' : offerDraft?.id ? 'Save changes' : 'Create offer'} width="min(720px, 96vw)">{offerDraft && <Form layout="vertical"><Form.Item label="Application"><SearchSelect disabled={Boolean(offerDraft.id)} value={offerDraft.applicationId} onChange={value => { const applicationId = Number(value); const candidate = candidates.find(row => row.id === applications.find(application => application.id === applicationId)?.candidateId); setOfferDraft({ ...offerDraft, applicationId, offeredCtc: candidate?.expectedCtc || 0 }); void loadOfferDocuments(applicationId) }} options={offerApplicationOptions} /></Form.Item>{offerDraft.applicationId > 0 && <Alert showIcon type={offerCandidate?.expectedCtc ? 'info' : 'warning'} message={offerCandidate?.expectedCtc ? `Candidate expected annual CTC: INR ${Number(offerCandidate.expectedCtc).toLocaleString('en-IN')}` : 'Expected CTC is missing. Update the candidate profile before negotiation.'} description="The amount below records the negotiated offer. Saving it does not change the candidate's expected CTC or complete HR approval." />}<Form.Item label={negotiationMode ? 'Negotiated annual CTC (INR)' : 'Offered annual CTC'}><InputNumber min={0} value={offerDraft.offeredCtc} onChange={value => setOfferDraft({ ...offerDraft, offeredCtc: Number(value || 0) })} /></Form.Item><Form.Item label="Currency"><Input value={offerDraft.currency} onChange={event => setOfferDraft({ ...offerDraft, currency: event.target.value.toUpperCase() })} /></Form.Item><Form.Item label="Proposed joining"><Input type="date" value={String(offerDraft.proposedJoiningDate || '').slice(0, 10)} onChange={event => setOfferDraft({ ...offerDraft, proposedJoiningDate: event.target.value })} /></Form.Item><Form.Item label="Expiry"><Input type="date" value={String(offerDraft.expiryDate || '').slice(0, 10)} onChange={event => setOfferDraft({ ...offerDraft, expiryDate: event.target.value })} /></Form.Item><Form.Item label="Global offer-letter document" extra="After saving this draft, use Generate letter in the Offers table. A manually uploaded current Offer Letter can also be linked here."><Select allowClear value={offerDraft.offerLetterAttachmentPublicId || undefined} onChange={offerLetterAttachmentPublicId => setOfferDraft({ ...offerDraft, offerLetterAttachmentPublicId })} options={offerDocumentOptions} placeholder="Generated or uploaded offer letter" /></Form.Item><Form.Item label="Remarks"><Input.TextArea value={offerDraft.remarks} onChange={event => setOfferDraft({ ...offerDraft, remarks: event.target.value })} /></Form.Item></Form>}</RecruitmentEditorDrawer>
    <Modal className="recruitment-offer-mail-modal" open={!!offerDocumentRelease} title={releaseIntent?.requiresApproval ? 'Submit offer for approval' : 'Release offer and request documents'} width="min(900px, 96vw)" okText={releaseIntent?.requiresApproval ? 'Submit for approval' : 'Release offer'} confirmLoading={offerDocumentBusy} closable={!offerDocumentBusy} maskClosable={false} onCancel={() => { if (!offerDocumentBusy) { setOfferDocumentRelease(null); releaseAgent.cancel() } }} onOk={() => void releaseOfferWithDocuments()} okButtonProps={{ disabled: !releaseIntent || !offerDocuments.ready || (releaseSendsEmail && (!offerComposer.ready || offerComposer.uploading || !!offerComposer.validationError)) || offerDocumentBusy }} cancelButtonProps={{ disabled: offerDocumentBusy }}>
      {!releaseIntent && <Alert type={offerReleaseIntent.error ? 'error' : 'info'} showIcon message={offerReleaseIntent.error || 'Checking offer approval requirements…'} action={offerReleaseIntent.error ? <Button onClick={() => setOfferReleaseIntentRevision(value => value + 1)}>Retry</Button> : undefined} />}
      {releaseIntent?.requiresApproval && <Alert type="info" showIcon message="This offer needs approval first." description="No candidate email will be sent now. After approval, open Release to choose Cc/Bcc recipients, the message, attachments and requested documents." />}
      {offerDocumentRelease?.offerLetterAttachmentPublicId && <OfferLetterPreview publicId={offerDocumentRelease.offerLetterAttachmentPublicId} title={offerDocumentRelease.candidateName + ' · ' + offerDocumentRelease.offerNumber} label="Review offer letter" />}
      {offerDocumentRelease && releaseSendsEmail && <RecruitmentMailComposerFields composer={offerComposer} recipients={[{ id: String(offerDocumentRelease.id), name: offerDocumentRelease.candidateName, email: releaseIntent?.candidateEmail || releaseApplication?.candidateEmail || releaseCandidate?.email }]}
        lockedFiles={offerDocumentRelease.offerLetterAttachmentPublicId ? [{ id: offerDocumentRelease.offerLetterAttachmentPublicId, name: releaseIntent?.fileName || `${offerDocumentRelease.offerNumber}.pdf`, sizeBytes: releaseIntent?.fileSizeBytes || 0, locked: true }] : []}
        onPreviewLocked={async file => { await openAttachmentWithTicket(file.id, 'Preview') }} />}
      {releaseSendsEmail && <p>These document details will be sent with the offer. Choose the documents to request and mark the mandatory items.</p>}
      {offerDocumentError && <Alert type="error" showIcon message={offerDocumentError} style={{ marginBottom: 12 }} action={offerDocumentError.includes('Approval requirements changed.') ? <Button disabled={offerDocumentBusy} onClick={() => { setOfferDocumentAttempted(false); setOfferDocumentError(''); setOfferReleaseIntentRevision(value => value + 1) }}>Refresh approval requirements</Button> : undefined} />}
      {releaseSendsEmail && <OfferDocumentRequestFields fields={offerDocuments.fields} value={offerDocuments.documentRequests} onChange={offerDocuments.setDocumentRequests} loading={offerDocuments.loading} error={offerDocuments.error} disabled={offerDocumentBusy || offerDocumentAttempted} onRetry={offerDocumentAttempted ? undefined : offerDocuments.refresh} />}
      {releaseIntent?.requiresApproval && offerDocuments.error && <Alert type="error" showIcon message={offerDocuments.error} action={<Button onClick={offerDocuments.refresh}>Retry</Button>} />}
    </Modal>
    {offerConversation && (!initialClientId || offerConversation.clientId === initialClientId) && <RecruitmentMailConversation key={`${offerConversation.clientId}:${offerConversation.sourceType}:${offerConversation.sourceId}`} clientId={offerConversation.clientId} sourceId={offerConversation.sourceId} sourceType={offerConversation.sourceType} candidateName={offerConversation.candidateName} onClose={() => setOfferConversation(null)} />}
    <Modal open={!!offerStatusDraft} title={offerStatusDraft ? `${offerStatusDraft.status} offer ${offerStatusDraft.row.offerNumber}` : 'Offer status'} onCancel={() => setOfferStatusDraft(null)} onOk={() => void saveOfferStatusDraft()} okButtonProps={{ disabled: !offerStatusDraft?.reason.trim() }}>{offerStatusDraft && <Form layout="vertical"><Form.Item label="Reason" required><Input.TextArea rows={4} value={offerStatusDraft.reason} onChange={event => setOfferStatusDraft({ ...offerStatusDraft, reason: event.target.value })} placeholder="This reason is retained in the candidate timeline and audit trail." /></Form.Item></Form>}</Modal>
  </div>
}
