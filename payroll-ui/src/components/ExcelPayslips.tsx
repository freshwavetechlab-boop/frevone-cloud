import ViewMenu from './ViewMenu'
import { clientChoice, clientSelectProps, ClientOptionLabel } from './ClientOption'
import ExcelWorkbookDependencies from './ExcelWorkbookDependencies'
import ExcelPayslipMappingPreview from './ExcelPayslipMappingPreview'
import { captureWorkbook, collectWorkbookDependencies, restoreCapturedWorkbooks, workbookSourcesConfirmed, type CapturedWorkbook, type WorkbookMapping, type WorkbookCaptureFields } from '../utils/workbookDependencyCapture'
import ExcelPayslipOverview from './ExcelPayslipOverview'
import ExcelPayslipEmployeeSummary from './ExcelPayslipEmployeeSummary'
import { buildPayslipEmployeeGroups } from '../utils/excelPayslipEmployeeGroups'
import type { ExcelPayslipClient } from '../services/excelPayslipService'
import ExcelPayslipAttendanceValue from './ExcelPayslipAttendanceValue'
import ExcelPayslipSourceCodeSelection from './ExcelPayslipSourceCodeSelection'
import { attendanceDayText, calendarMonthDays, savedPayslipAttendance, sourceDayText } from '../utils/excelPayslipAttendanceDisplay'
import ExcelPayslipBatchLifecycle from './ExcelPayslipBatchLifecycle'
import ExcelPayslipConsolidation, { ExcelPayslipConsolidationHistory, ExcelPayslipRetainedSource } from './ExcelPayslipConsolidation'
import { saveBatchWithOriginalWorkbooks, type RetainedWorkbookCache } from '../services/excelPayslipLifecycleService'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Checkbox, Descriptions, Divider, Drawer, Dropdown, Empty, Form, Input, InputNumber, Segmented, Select, Space, Spin, Tag, Tooltip } from 'antd'
import { CloseOutlined, DownOutlined, DownloadOutlined, EditOutlined, FilePdfOutlined, FolderOpenOutlined, ReloadOutlined, SendOutlined, UploadOutlined } from '@ant-design/icons'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { useExcelPayslipEmailStatus } from '../hooks/useExcelPayslipEmailStatus'
import { useExcelPayslipMailJobs } from '../hooks/useExcelPayslipMailJobs'
import { applySuggestedPayslipBlankAmounts, buildExcelPayslipRows, buildPayslipCalculationSource, defaultPayslipMapping, excelColumnLetter, formatExcelPayslipAmount, formatPayslipSourceCell, inferPayslipMonth, isPayslipAmountKind, payslipColumnKinds, payslipHeaders, payslipHeaderSignature, payslipPhoneValue, type PayslipColumn, type PayslipColumnKind, type PayslipSheet } from '../utils/excelPayslipImport'
import ExcelPayslipMonthTools from './ExcelPayslipMonthTools'
import ExcelPayslipMailProgress from './ExcelPayslipMailProgress'
import ExcelPayslipBulkAmountEditor from './ExcelPayslipBulkAmountEditor'
import ExcelPayslipEmailUpdates from './ExcelPayslipEmailUpdates'
import ExcelPayslipBatchUpdate from './ExcelPayslipBatchUpdate'
import { isPayslipEmailList, payslipEmailExport, readPayslipEmailUpdates } from '../utils/excelPayslipEmailUpdates'
import { downloadXlsx } from '../utils/xlsx'
import { canQueuePayslipEmail, canQueueCorrectedPayslipEmail, correctedPayslipResendBlockReason, payslipSentCopyLabel } from '../utils/excelPayslipDelivery'
import { buildEditablePayslipSheet, downloadExcelPayslipTemplate } from '../utils/excelPayslipTemplate'
import { getExcelPayslipBatch, getExcelPayslipCalculation, getExcelPayslipClients, getExcelPayslipHistory, getExcelPayslipPdf, getExcelPayslipProfile, getExcelPayslipTemplates, startExcelPayslipMailJob, requestExcelPayslipEmailIds, type ExcelPayslipBatch, type ExcelPayslipCalculationSource, type ExcelPayslipDelivery, type ExcelPayslipMailJob, type ExcelPayslipRow, type PayslipIdentityMatch, type ExcelPayslipSendRequest, type ExcelPayslipSummary, type ExcelPayslipTemplate } from '../services/excelPayslipService'
import { useAuthSession } from './AuthGate'
import { toast } from './ToastProvider'
import DataTable from './DataTable'
import FileDropZone from './FileDropZone'
import ExcelPayslipEmployeeCodes from './ExcelPayslipEmployeeCodes'
import ExcelPayslipCodePreview from './ExcelPayslipCodePreview'
import ExcelPayslipEmployeePreview from './ExcelPayslipEmployeePreview'
import ExcelPayslipRowDetails from './ExcelPayslipRowDetails'
import { payslipPreviewCodes, payslipPreviewIdentities } from '../utils/excelPayslipCodePreview'
import { getPayslipEmployeeCodeOptions, validPayslipCodeOptions, type PayslipEmployeeCodeGeneration } from '../services/excelPayslipService'
import ExcelPayrollSetup from './ExcelPayrollSetupWorkspace'
import ExcelPayslipAmountEditor, { ExcelPayslipWarnings, PayslipReconciliation } from './ExcelPayslipReview'
import { correctPayslipAmounts, correctPayslipBatchAmounts } from '../utils/excelPayslipReview'
import EmployeeResignationAction from './EmployeeResignationAction'
import { buildPayslipMappingEvidence } from '../utils/excelPayslipMapping'
import { consolidatePayslipWorkbooks, suggestPayslipWorksheet, type PayslipWorkbookPart } from '../utils/excelPayslipConsolidation'
import { suggestExcelPayslipMapping } from '../services/excelPayslipService'
import { reviewExcelPayslipNegativeAmount, reviewExcelPayslipWarnings } from '../services/excelPayslipService'
import './EmployeeResignation.css'
import { PageHeaderPortal } from './layout/AppPageHeader'
import './ExcelPayslips.css'
import { currentPayslip, mergePayslipMasterDetails, payslipDesignation } from '../utils/excelPayslipPresentation'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { fillMissingPayslipLocations, workLocationColumns } from '../utils/excelPayslipLocation'
import { savedPayslipHistoryScope, savedPayslipLocationKey, savedPayslipMonthLabel } from '../utils/excelPayslipHistoryScope'

type Action = { kind: 'preview' | 'download' | 'send' | 'resend-corrected'; rowIds: string[] }
type MailTab = 'All' | 'Pending' | 'Queued' | 'Sent' | 'Attention' | 'Missing'
const mailLabels = { Missing: 'Email missing', All: 'All', Pending: 'Not sent', Queued: 'Queued', Sent: 'Employee SMTP accepted / delivered', Bounced: 'Not delivered', Deferred: 'Delayed', Delivered: 'Delivered', Attention: 'Needs attention', Failed: 'Failed', Unknown: 'Needs attention' }
const mailColors = { Pending: 'default', Queued: 'processing', Sent: 'success', Failed: 'error', Unknown: 'warning', Bounced: 'error', Deferred: 'warning', Delivered: 'success' }
const amount = formatExcelPayslipAmount
const sum = (items: { amount: number }[]) => items.reduce((total, item) => total + item.amount, 0)
const emailValid = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
const categoryKind = (category: string): PayslipColumnKind => ({ Earning: 'earning', Deduction: 'deduction', Employer: 'employer', Information: 'info' }[category] as PayslipColumnKind) || 'info'
const batchSummary = ({ rows, ...batch }: ExcelPayslipBatch): ExcelPayslipSummary => ({ ...batch, rowCount: rows.length })
const templateWarningSummary = (warnings: string[]) => [...warnings.slice(0, 3), ...(warnings.length > 3 ? [`${warnings.length - 3} more source review notes. Review exclusions and original source rows before saving.`] : [])].join(' ')

export default function ExcelPayslips() {
  const session = useAuthSession()
  const [searchParams, setSearchParams] = useSearchParams()
  const hasLinkedClient = searchParams.has('clientId')
  const linkedClientId = Number(searchParams.get('clientId') || 0), linkedBatchId = searchParams.get('batchId') || ''
  const linkedMailJobId = searchParams.get('mailJobId') || ''
  const linkedSetupReview = searchParams.get('reviewSetup') === '1'
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [consolidationOpen, setConsolidationOpen] = useState(false), [showRetainedVersions, setShowRetainedVersions] = useState(false)
  const [retainedSourceId, setRetainedSourceId] = useState(''), [consolidationRevision, setConsolidationRevision] = useState(0)
  const canManage = Boolean(session?.user.permissions.some(permission => ['payroll.run', 'payroll.approve', 'payroll.payments'].includes(permission)))
  const canConfigurePayroll = ['settings.manage', 'employees.manage', 'payroll.run'].every(permission => session?.user.permissions.includes(permission))
  const canManageEmployees = Boolean(session?.user.permissions.includes('employees.manage'))
  const [setupRows, setSetupRows] = useState<string[] | null>(null)
  const [compactActions, setCompactActions] = useState(() => window.matchMedia('(max-width: 900px)').matches)
  useEffect(() => { const media = window.matchMedia('(max-width: 900px)'); const update = () => setCompactActions(media.matches); media.addEventListener('change', update); return () => media.removeEventListener('change', update) }, [])
  const [clients, setClients] = useState<ExcelPayslipClient[]>([])
  const [chosenClientId, setChosenClientId] = useSessionPreference(`excel-payslips:${session?.user.id}:client`, 0)
  const fixedClientId = clients.length === 1 && clients[0].id === session?.user.clientId && !session.user.permissions.includes('security.manage') ? clients[0].id : 0
  const requestedClientId = hasLinkedClient ? linkedClientId : fixedClientId || chosenClientId
  const clientId = clients.find(client => client.id === requestedClientId)?.id || 0
  const clientName = clients.find(client => client.id === clientId)?.name || ''
  const supportsLocationBatches = clients.find(client => client.id === clientId)?.locationBatchesSupported === true
  const supportsCorrectedResend = clients.find(client => client.id === clientId)?.correctedResendSupported === true
  const supportsBulkUpdate = clients.find(client => client.id === clientId)?.bulkUpdateSupported === true
  const [view, setView] = useSessionPreference<'Table' | 'Cards'>(`excel-payslips:${session?.user.id}:${clientId}:view`, 'Table')
  const [lastBatchId, setLastBatchId] = useSessionPreference(`excel-payslips:${session?.user.id}:${clientId}:batch`, '')
  const [selectedIds, setSelectedIds] = useSessionPreference<string[]>(`excel-payslips:${session?.user.id}:${clientId}:${lastBatchId}:selection`, [])
  const [history, setHistory] = useState<ExcelPayslipSummary[]>([]), [templates, setTemplates] = useState<ExcelPayslipTemplate[]>([])
  const latestByMonth = useMemo(() => {
    const latest = new Map<string, string>()
    for (const row of history.filter(item => !item.isConsolidatedSource || item.consolidationStale).sort((a, b) => ((Date.parse(b.createdAtUtc) || 0) - (Date.parse(a.createdAtUtc) || 0)) || b.id.localeCompare(a.id))) {
      if (!latest.has(row.month)) latest.set(row.month, row.id)
    }
    return latest
  }, [history])
  const [batch, setBatch] = useState<ExcelPayslipBatch | null>(null)
  const [employeeRowsView, setEmployeeRowsView] = useSessionPreference<'Payslips' | 'Source reconciliation'>(`excel-payslips:${session?.user.id}:${clientId}:${batch?.id}:employee-rows`, 'Payslips')
  const originalFiles = useRef<File[]>([])
  const retainedOriginals = useRef<RetainedWorkbookCache>(new Map())
  const emailStatus = useExcelPayslipEmailStatus(clientId, batch)
  const mailJobs = useExcelPayslipMailJobs(clientId, batch?.clientId === clientId ? batch.id : '')
  const [preferredMailJob, setPreferredMailJob] = useSessionPreference(`excel-payslips:${session?.user.id}:${clientId}:${batch?.id}:mail-job`, '')
  const [hiddenProgress, setHiddenProgress] = useSessionPreference(`excel-payslips:${session?.user.id}:${clientId}:${batch?.id}:hidden-progress`, '')
  const [progressExpanded, setProgressExpanded] = useSessionPreference(`excel-payslips:${session?.user.id}:${clientId}:${batch?.id}:progress-expanded`, false)
  const progressKey = mailJobs.jobs.map(job => job.id).sort().join(',') || (mailJobs.error ? 'error' : '')
  const progressVisible = Boolean(progressKey) && hiddenProgress !== progressKey
  const [tableMailTab, setTableMailTab] = useSessionPreference<MailTab>(`excel-payslips:${session?.user.id}:${clientId}:${batch?.id}:table-mail-status`, 'All')
  const [mailTab, setMailTab] = useState<MailTab>('All')
  const [loading, setLoading] = useState(false), [clientsLoading, setClientsLoading] = useState(true), [historyLoading, setHistoryLoading] = useState(false)
  const [templatesReady, setTemplatesReady] = useState(false), [templatesLoading, setTemplatesLoading] = useState(false), [templatesError, setTemplatesError] = useState(''), [templatesReload, setTemplatesReload] = useState(0)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [exportWarnings, setExportWarnings] = useState<string[]>([])
  const [historyOpen, setHistoryOpen] = useState(false), [importOpen, setImportOpen] = useState(false)
  const [editingBatchId, setEditingBatchId] = useState('')
  const [importLocationLabel, setImportLocationLabel] = useState('')
  const [missingWorkLocation, setMissingWorkLocation] = useState('')
  const [batchLocationFilter, setBatchLocationFilter] = useSessionPreference(`excel-payslips:${session?.user.id}:${clientId}:location`, '')
  const [savedMonthFilter, setSavedMonthFilter] = useSessionPreference(`excel-payslips:${session?.user.id}:${clientId}:month`, '')
  const newLocationImportId = useRef(crypto.randomUUID().replaceAll('-', ''))
  const [locationFileQueue, setLocationFileQueue] = useState<File[]>([])
  const [separateLocationFiles, setSeparateLocationFiles] = useState(true)
  const [emailUpdatesBatch, setEmailUpdatesBatch] = useState('')
  const [bulkUpdateBatch, setBulkUpdateBatch] = useState('')
  const [emailUpdatesDraft, setEmailUpdatesDraft] = useState<{ batchId: string; fileName: string; preview: ReturnType<typeof readPayslipEmailUpdates> }>()
  const [monthTools, setMonthTools] = useState<'calculate' | 'variance' | null>(null)
  const [sheets, setSheets] = useState<PayslipSheet[]>([]), [sheetName, setSheetName] = useState(''), [fileName, setFileName] = useState('')
  const [dependencyBooks, setDependencyBooks] = useState<CapturedWorkbook[]>([]), [dependencyRootKey, setDependencyRootKey] = useState('')
  const [dependencyMappings, setDependencyMappings] = useState<WorkbookMapping[]>([]), [reviewedCaptureKey, setReviewedCaptureKey] = useState(''), [referenceOnly, setReferenceOnly] = useState(false)
  const [sourceParts, setSourceParts] = useState<PayslipWorkbookPart[]>([]), [reviewSourceSplits, setReviewSourceSplits] = useState(false)
  const [headerRow, setHeaderRow] = useState(5), [month, setMonth] = useState(''), [templateId, setTemplateId] = useState('')
  // Accept the existing boolean state during hot refresh so an open unsaved import is retained.
  const [simpleLayout, setSimpleLayout] = useState<boolean | { simpleLayout: boolean; employeeCodeGeneration?: PayslipEmployeeCodeGeneration; saveStage?:string }>(false)
  const importOptions = typeof simpleLayout === 'boolean' ? { simpleLayout } : simpleLayout
  const [columns, setColumns] = useState<PayslipColumn[]>([]), [signature, setSignature] = useState(''), [profileLoading, setProfileLoading] = useState(false)
  const [suggesting, setSuggesting] = useState(false), [mappingReview, setMappingReview] = useState<number[]>([])
  const suggestionRequest = useRef<AbortController | null>(null)
  const mappingBusy = profileLoading || suggesting
  const [excludedRows, setExcludedRows] = useState<number[]>([]), [importError, setImportError] = useState(''), [mappingNotice, setMappingNotice] = useState('')
  const [review, setReview] = useState<(ExcelPayslipRow & {previewIdentity?:PayslipIdentityMatch}) | null>(null)
  const [warningsOpen, setWarningsOpen] = useState(false)
  const [correction, setCorrection] = useState<{ sheet: PayslipSheet; columns: PayslipColumn[]; sourceRow: number; sourceRows?: number[]; clientId: number } | null>(null)
  const [action, setAction] = useState<Action | null>(null), [acknowledgeWarnings, setAcknowledgeWarnings] = useState(false)
  const resendingCorrected = action?.kind === 'resend-corrected'
  const emailing = action?.kind === 'send' || resendingCorrected
  const [acknowledgedResendKey, setAcknowledgedResendKey] = useState('')
  const [resendFilteredIds, setResendFilteredIds] = useState<string[] | null>(null)
  const captureResendFilteredRows = useCallback((filtered: ExcelPayslipRow[]) => {
    const ids = filtered.map(row => row.id)
    setResendFilteredIds(current => current?.length === ids.length && current.every((id, index) => id === ids[index]) ? current : ids)
  }, [])
  const [amountDecimalPlaces, setAmountDecimalPlaces] = useState<0 | 2>(0)
  const [sendMode, setSendMode] = useState<'Individual' | 'Combined'>('Combined'), [combinedEmail, setCombinedEmail] = useState(''), [emailOverrides, setEmailOverrides] = useState<Record<string, string>>({})
  const [excludedRecipientIds, setExcludedRecipientIds] = useState<string[]>([]), [excludeMissingRecipients, setExcludeMissingRecipients] = useState(true)
  const [nextEmailMode, setNextEmailMode] = useState<'Individual' | 'Combined' | null>(null)
  const [actionMailJob, setActionMailJob] = useState<ExcelPayslipMailJob | null>(null)
  const currentActionMailJob = actionMailJob ? mailJobs.jobs.find(job => job.id === actionMailJob.id) || actionMailJob : null
  const [requestMissingEmails, setRequestMissingEmails] = useState(false)
  const [attachRequestPayslips, setAttachRequestPayslips] = useState(false)
  const pendingEmailRequest = useRef<import('../services/excelPayslipService').ExcelPayslipEmailRequest | null>(null)
  const [actionError, setActionError] = useState(''), [pdfUrl, setPdfUrl] = useState(''), [delivery, setDelivery] = useState<ExcelPayslipDelivery[]>([]), [sendProgress, setSendProgress] = useState(''), [pendingSendIds, setPendingSendIds] = useState<string[]>([])
  const iframe = useRef<HTMLIFrameElement>(null), scope = useRef(0), batchSequence = useRef(0), profileSequence = useRef(0), inFlight = useRef(false)
  const pendingJobRequest = useRef<ExcelPayslipSendRequest | null>(null)
  const editingCalculation = useRef<Pick<ExcelPayslipCalculationSource, 'sourceBatchId' | 'attendanceColumnIndex' | 'monthDaysCell'> & Partial<WorkbookCaptureFields>>({})
  const currentClient = useRef(clientId)
  const savedScope = useMemo(() => savedPayslipHistoryScope(history, clientId, savedMonthFilter, batchLocationFilter, batch), [history, clientId, savedMonthFilter, batchLocationFilter, batch])
  const lastLink = useRef({ clientId, batchId: linkedBatchId, reviewSetup: linkedSetupReview })
  const [masterRefreshing, setMasterRefreshing] = useState(false)
  const masterRefreshPending = useRef(false)
  const refreshMasterDetails = useCallback(async (reportError = false) => {
    if (!batch || batch.clientId !== clientId || busy || loading || importOpen || setupRows || action || correction || monthTools || bulkUpdateBatch || masterRefreshPending.current) return
    const requestedScope = scope.current, requestedBatch = batch.id
    masterRefreshPending.current = true; setMasterRefreshing(true)
    try {
      const result = await getExcelPayslipBatch(clientId, requestedBatch, true)
      if (requestedScope !== scope.current || currentClient.current !== clientId) return
      if (!result.ok || !result.data) { if (reportError) setError(result.error || 'Employee Master details could not be refreshed.'); return }
      const fresh = result.data
      setBatch(current => current ? mergePayslipMasterDetails(current, fresh) : current)
      setReview(current => {
        const latest = fresh.rows.find(row => row.id === current?.id && row.sourceRow === current.sourceRow)
        return current && latest ? {...current,...currentPayslip(latest)} : current
      })
    } finally { masterRefreshPending.current = false; setMasterRefreshing(false) }
  }, [clientId, batch, busy, loading, importOpen, setupRows, action, correction, monthTools, bulkUpdateBatch])
  useEffect(() => {
    const unsubscribe = clientId && onEmployeeMasterSaved(clientId, () => void refreshMasterDetails())
    const refresh = () => { if (document.visibilityState === 'visible') void refreshMasterDetails() }
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh)
    const interval=window.setInterval(refresh,30000)
    return () => {
      if (unsubscribe) unsubscribe()
      window.clearInterval(interval);window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh)
    }
  }, [clientId, refreshMasterDetails])
  const chooseClient = (value: number | undefined) => {
    if (busy) return
    const nextClientId = clients.find(client => client.id === value)?.id || 0
    if (nextClientId !== clientId) { ++scope.current; ++batchSequence.current; currentClient.current = nextClientId; suggestionRequest.current?.abort() }
    setChosenClientId(nextClientId)
    if (hasLinkedClient || linkedBatchId || linkedMailJobId) { const next = new URLSearchParams(searchParams); next.delete('clientId'); next.delete('batchId'); next.delete('mailJobId'); next.delete('reviewSetup'); setSearchParams(next, { replace: true }) }
  }
  const rememberBatch = (id: string, saved?: Pick<ExcelPayslipBatch, 'month' | 'locationLabel'>) => {
    setLastBatchId(id); setChosenClientId(clientId)
    if (saved) { setSavedMonthFilter(saved.month); setBatchLocationFilter(savedPayslipLocationKey(saved)) }
    setClients(current => current.map(client => client.id === clientId ? { ...client, hasSavedBatch: true } : client))
    if (linkedBatchId) { const next = new URLSearchParams(searchParams); next.delete('batchId'); setSearchParams(next, { replace: true }) }
  }
  const chooseMailJob = (id: string) => {
    setPreferredMailJob(id)
    if (linkedMailJobId) { const next = new URLSearchParams(searchParams); next.delete('mailJobId'); setSearchParams(next, { replace: true }) }
  }
  const closeBatch = () => {
    if (busy) return
    ++batchSequence.current
    setBatch(null); setLastBatchId(''); setSelectedIds([]); setPreferredMailJob(''); setSetupRows(null)
    setReview(null); setWarningsOpen(false); setCorrection(null); setAction(null); setMonthTools(null); setImportOpen(false); setLoading(false); setNotice(''); setError('')
    const next = new URLSearchParams(searchParams); next.delete('batchId'); next.delete('mailJobId'); next.delete('reviewSetup')
    setSearchParams(next, { replace: true })
  }
  const handleBatchDeleted = async (deletedBatchId: string) => {
    const requestedClient = clientId, requestedScope = scope.current
    setHistory(current => current.filter(item => item.id !== deletedBatchId))
    if (batch?.id === deletedBatchId) closeBatch()
    setNotice('Unused batch permanently deleted. Payroll history and any retained original files were preserved.')
    const result = await getExcelPayslipClients()
    if (requestedClient !== currentClient.current || requestedScope !== scope.current) return
    if (result.ok) setClients(result.data)
    else setError('The batch was deleted, but saved-batch indicators could not refresh. Reload the client list to check the remaining batches.')
  }
  const chooseSavedMonth = (value: string) => {
    if (busy || loading || historyLoading || value === savedScope.month) return
    closeBatch(); setSavedMonthFilter(value); setBatchLocationFilter(''); setHistoryOpen(true)
  }
  const chooseSavedLocation = (value: string) => {
    if (busy || loading || historyLoading || value === savedScope.location) return
    closeBatch(); setBatchLocationFilter(value); setHistoryOpen(true)
  }
  const savedScopeControls = (drawer = false) => <Space wrap className="excel-payslip-saved-scope">
    <Select aria-label={drawer ? 'Saved payslips salary month' : 'Excel payslips salary month'} placeholder="Salary month" value={savedScope.month || undefined} disabled={busy || loading || historyLoading || !clientId || !savedScope.months.length} loading={historyLoading} options={savedScope.months.map(value => ({ value, label: savedPayslipMonthLabel(value) }))} onChange={chooseSavedMonth} className="excel-payslip-saved-month" />
    <Select aria-label={drawer ? 'Saved payslips location' : 'Excel payslip location'} value={savedScope.location} disabled={busy || loading || historyLoading || !clientId || !savedScope.month} showSearch optionFilterProp="label" options={[{ value: '', label: 'All locations' }, ...savedScope.locations]} onChange={chooseSavedLocation} className="excel-payslip-saved-location" />
  </Space>
  const sheet = sheets.find(item => item.name === sheetName)
  useEffect(() => { setMissingWorkLocation('') }, [clientId, sheetName, editingBatchId, importOpen])
  const workbookTemplate = sheet?.template
  // Editing a source cell must not reload the profile and replace an operator's
  // in-progress mappings when the actual worksheet headings are unchanged.
  const headerValues = JSON.stringify(sheet ? payslipHeaders(sheet, headerRow) : [])
  const headers = useMemo<string[]>(() => JSON.parse(headerValues), [headerValues])
  const imported = useMemo(() => sheet ? buildExcelPayslipRows({ ...sheet, ...(sheet.template ? { template: { ...sheet.template, month } } : {}) }, headerRow, columns, excludedRows) : { rows: [], issues: [], excludedRows: [], excludedDetails: [] }, [sheet, headerRow, columns, excludedRows, month])
  const dependencyReport = useMemo(() => {
    try { return sheet ? collectWorkbookDependencies(sheet, dependencyRootKey, dependencyBooks, dependencyMappings, columns, headerRow, imported.excludedRows) : null }
    catch (failure) { return { issues: [failure instanceof Error ? failure.message : 'Dependency capture failed. Review the supplied files.'], references: [], reviewKey: 'invalid', needsReview: true, fields: null } }
  }, [sheet, dependencyRootKey, dependencyBooks, dependencyMappings, columns, headerRow, imported.excludedRows])
  const template = templates.find(item => String(item.id) === templateId)
  const rows = batch?.clientId === clientId ? batch.rows.map(currentPayslip) : []
  const employeeGrouping = useMemo(() => batch?.clientId === clientId ? buildPayslipEmployeeGroups(batch) : null, [batch, clientId])
  const hasReviewedSourceParts = (employeeGrouping?.reviewedLocationSplitCount || 0) > 0
  // Legacy "Employees" preferences selected the source inspector. Keep normal
  // payslip actions available unless reconciliation is explicitly requested.
  const showingEmployeeSummary = hasReviewedSourceParts && employeeRowsView === 'Source reconciliation'
  const attendanceDays = new Map(rows.map(row => [row.id, savedPayslipAttendance(row)]))
  const monthDays = calendarMonthDays(batch?.month || '')
  const rowAttendance = (row: ExcelPayslipRow) => attendanceDays.get(row.id) || savedPayslipAttendance(row)
  const hasOtherSourceDays = rows.some(row => rowAttendance(row).source.status !== 'Not mapped')
  const activeMailTab = view === 'Cards' ? mailTab : tableMailTab
  const visibleRows = rows.filter(row => activeMailTab === 'All' || (activeMailTab === 'Missing' ? !emailValid(row.email.trim()) : activeMailTab === 'Attention' ? ['Failed', 'Unknown', 'Bounced', 'Deferred'].includes(emailStatus.statuses.get(row.id)?.status || '') : activeMailTab === 'Sent' ? ['Sent', 'Delivered'].includes(emailStatus.statuses.get(row.id)?.status || '') : emailStatus.statuses.get(row.id)?.status === activeMailTab))
  const validSelection = showingEmployeeSummary ? [] : selectedIds.filter(id => visibleRows.some(row => row.id === id))
  const eligibleRows = rows.filter(row => !row.employment?.blockedForMonth)
  const exitCandidates = rows.filter(row => validSelection.includes(row.id))
  const exitEmployees = exitCandidates.every(row => row.employment?.employeeId && !row.employment.lastWorkingDate && row.employment.status === 'Active' && !row.employment.identityReviewRequired)
    ? [...new Map(exitCandidates.map(row => [row.employment!.employeeId!, { id: row.employment!.employeeId!, employeeCode: row.employment!.employeeCode, name: row.employeeName }])).values()] : []
  const canEmailRow = (id: string, mode: 'Individual' | 'Combined' = 'Individual', recipient = '') => {
    const row = rows.find(row => row.id === id)
    const email = mode === 'Individual' ? resendingCorrected ? row?.email ?? '' : emailOverrides[id] ?? row?.email ?? '' : recipient
    return !row?.employment?.blockedForMonth && emailStatus.ready && (resendingCorrected
      ? supportsCorrectedResend && !row?.employment?.identityReviewRequired && mode === 'Individual' && emailValid(email.trim()) && canQueueCorrectedPayslipEmail(emailStatus.statuses.get(id))
      : canQueuePayslipEmail(emailStatus.statuses.get(id), mode, email))
  }
  const emailTargets = (validSelection.length ? validSelection : visibleRows.map(row => row.id)).filter(id => !rows.find(row => row.id === id)?.employment?.blockedForMonth && emailStatus.ready)
  const tabCounts = { All: rows.length, Pending: 0, Queued: 0, Sent: 0, Attention: 0, Missing: rows.filter(row => !emailValid(row.email.trim())).length }
  for (const row of rows) { const status = emailStatus.statuses.get(row.id)?.status; if (status) tabCounts[['Failed', 'Unknown', 'Bounced', 'Deferred'].includes(status) ? 'Attention' : status === 'Delivered' ? 'Sent' : status as 'Pending' | 'Queued' | 'Sent']++ }
  const actionRows = action ? rows.filter(row => action.rowIds.includes(row.id)) : []
  const selectedMailRows = actionRows.filter(row => !excludedRecipientIds.includes(row.id) && (sendMode !== 'Individual' || canEmailRow(row.id) && (!excludeMissingRecipients || emailValid((emailOverrides[row.id] ?? row.email).trim()))))
  const resendReviewRows = resendingCorrected && pendingSendIds.length ? actionRows.filter(row => pendingSendIds.includes(row.id)) : selectedMailRows
  const resendReviewKey = JSON.stringify([clientId, batch?.id, batch?.month, amountDecimalPlaces, resendReviewRows.map(row => [row.id, row.email])])
  const acknowledgeResend = resendingCorrected && acknowledgedResendKey === resendReviewKey
  const setAcknowledgeResend = (value: boolean) => setAcknowledgedResendKey(value ? resendReviewKey : '')
  const missingEmailRows = actionRows.filter(row => !emailValid((emailOverrides[row.id] ?? row.email).trim()))
  const emailRequestRows = actionRows.filter(row => !emailValid(row.email.trim()) && (!emailValid(combinedEmail) || canEmailRow(row.id, 'Combined', combinedEmail)))
  const requestingEmailIds = !resendingCorrected && sendMode === 'Combined' && requestMissingEmails
  const warningRows = (requestingEmailIds ? attachRequestPayslips ? emailRequestRows : [] : emailing ? selectedMailRows : actionRows).filter(row => row.warnings.length)
  const needsAck = warningRows.length > 0 && !acknowledgeWarnings
  useEffect(() => { currentClient.current = clientId }, [clientId])

  useEffect(() => {
    let active = true
    void getExcelPayslipClients().then(result => { if (!active) return; setClients(result.data); if (!result.ok) setError(result.error); setClientsLoading(false) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    const token = ++scope.current
    void Promise.resolve().then(async () => {
      if (token !== scope.current) return
      setSetupRows(null); setConsolidationOpen(false); setShowRetainedVersions(false); setRetainedSourceId('')
      setWarningsOpen(false); setCorrection(null)
      const batchToken = ++batchSequence.current
      originalFiles.current = []; retainedOriginals.current.clear()
      setDependencyBooks([]); setDependencyRootKey(''); setDependencyMappings([]); setReviewedCaptureKey(''); setReferenceOnly(false)
      setBatch(null); setHistory([]); setTemplates([]); setTemplatesReady(false); setTemplatesError(''); setTemplatesLoading(false); setAction(null); setImportOpen(false); setReview(null); setHistoryOpen(false); setMonthTools(null); setError(''); setNotice(''); setSheets([])
      setLoading(false); setBusy(false); setHistoryLoading(false); setExportWarnings([]); setMailTab('All'); setEditingBatchId(''); setSimpleLayout(false); setSourceParts([]); setReviewSourceSplits(false)
      setLocationFileQueue([]); setImportLocationLabel(''); newLocationImportId.current = crypto.randomUUID().replaceAll('-', '')
      if (!clientId) return
      setHistoryLoading(true)
      void getExcelPayslipHistory(clientId).then(result => {
        if (token !== scope.current) return
        if (result.ok) { setHistory(result.data); setClients(current => current.map(client => client.id === clientId ? { ...client, hasSavedBatch: result.data.length > 0 } : client)) }
        else setError(result.error || 'Unable to load saved payslips.')
        setHistoryLoading(false)
      })
      const batchToOpen = linkedBatchId || lastBatchId
      if (batchToOpen) {
        setLoading(true)
        void getExcelPayslipBatch(clientId, batchToOpen).then(result => {
          if (token !== scope.current || batchToken !== batchSequence.current) return
          if (result.ok && result.data) { setBatch(result.data); rememberBatch(result.data.id, result.data); if (linkedSetupReview && canConfigurePayroll) setSetupRows(result.data.rows.map(row => row.id)) }
          else setError(result.error || 'Unable to reopen the saved batch.')
          setLoading(false)
        })
      }
    })
    return () => { scope.current = token + 1 }
    // Client scope changes reset the workspace; the last batch is read once for that scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId])
  useEffect(() => {
    if (!importOpen || !clientId || templatesReady) return
    let active = true
    setTemplatesLoading(true); setTemplatesError('')
    void getExcelPayslipTemplates(clientId).then(result => {
      if (!active) return
      if (result.ok) { setTemplates(result.data); setTemplatesReady(true) }
      else setTemplatesError(result.error || 'Unable to load salary templates.')
      setTemplatesLoading(false)
    })
    return () => { active = false }
  }, [clientId, importOpen, templatesReady, templatesReload])
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const sequence = ++profileSequence.current
    void Promise.resolve().then(async () => {
      if (!active) return
      setColumns(defaultPayslipMapping(headers, sheet, headerRow)); setSignature(''); setExcludedRows([]); setMappingNotice(''); setTemplateId('')
      setProfileLoading(false)
      if (!headers.length || !clientId) return
      setProfileLoading(true)
      try {
        const nextSignature = await payslipHeaderSignature(headers)
        if (!active || sequence !== profileSequence.current) return
        setSignature(nextSignature)
        if (workbookTemplate?.clientId === clientId && workbookTemplate.headerRow === headerRow) {
          setColumns(workbookTemplate.columns); setExcludedRows(workbookTemplate.excludedSourceRows)
          setTemplateId(workbookTemplate.salaryTemplateId || '')
          setMappingNotice('Saved worksheet mapping restored. Review the column mapping and employee preview before updating saved payslips.')
          return
        }
        const result = await getExcelPayslipProfile(clientId, nextSignature, controller.signal)
        if (!active || sequence !== profileSequence.current) return
        setSignature(nextSignature)
        if (result.ok && result.data?.headerSignature === nextSignature && Array.isArray(result.data.columns) && result.data.columns.length === headers.length && result.data.columns.every((column, index) => column.columnIndex === index && column.sourceHeader === headers[index] && payslipColumnKinds.some(kind => kind.value === column.kind))) {
          setColumns(result.data.columns); setTemplateId(result.data.salaryTemplateId || ''); setMappingNotice('Saved mapping restored for these column headings.')
        } else if (!result.ok && result.status !== 404) setMappingNotice('Saved mapping is temporarily unavailable. Suggested mapping is ready; review each column and the employee preview before saving. The saved preset has not been changed.')
      } catch (failure) { if (active) setImportError(failure instanceof Error ? failure.message : 'Unable to prepare column mapping.') }
      finally { if (active) setProfileLoading(false) }
    })
    return () => { active = false; controller.abort() }
  }, [headers, clientId, headerRow, workbookTemplate])
  useEffect(() => {
    suggestionRequest.current?.abort(); suggestionRequest.current = null
    setSuggesting(false); setMappingReview([])
    return () => { suggestionRequest.current?.abort(); suggestionRequest.current = null }
  }, [clientId, sheet, headerRow, templateId, importOpen])
  useEffect(() => { return () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl) } }, [pdfUrl])

  const upload = async (file: File) => {
    if (!canManage || !clientId || busy || !supportsLocationBatches) return
    const requestedScope = scope.current
    originalFiles.current = []
    setBusy(true); setImportError(''); setMappingNotice('')
    try {
      const captured = await captureWorkbook(file), parsed = captured.sheets
      if (requestedScope !== scope.current) return
      if (isPayslipEmailList(parsed)) {
        if (!batch || batch.clientId !== clientId) throw new Error('Open the saved batch for this email list before uploading.')
        const preview = readPayslipEmailUpdates(parsed, batch)
        setEmailUpdatesDraft({ batchId: batch.id, fileName: file.name, preview }); setEmailUpdatesBatch(batch.id); setImportOpen(false)
        return
      }
      setSourceParts([]); setReviewSourceSplits(false)
      originalFiles.current = [file]
      setDependencyBooks([captured]); setDependencyRootKey(captured.key); setDependencyMappings([]); setReviewedCaptureKey(''); setReferenceOnly(false)
      if (parsed.some(item => item.template && item.template.clientId !== clientId)) throw new Error('This salary template belongs to another client. Select its client before importing.')
      const proposed = suggestPayslipWorksheet(parsed)
      const selected = parsed.find(item => item.template) || proposed?.sheet || parsed.find(item => item.name.toLowerCase() === 'calcultion') || parsed[0]
      const proposedHeader = selected.template?.headerRow || (proposed?.sheet === selected ? proposed.headerRow : undefined) || selected.rows.find(row => row.cells.some(cell => cell?.value.toLowerCase().trim() === 'name of the person'))?.sourceRow || selected.rows.find(row => row.cells.some(cell => cell?.value.trim()))?.sourceRow || 1
      newLocationImportId.current = crypto.randomUUID().replaceAll('-', '')
      setImportLocationLabel(file.name.replace(/\.[^.]+$/, '').slice(0, 190))
      setSheets(parsed); setSheetName(selected.name); setHeaderRow(proposedHeader); setMonth(selected.template?.month || inferPayslipMonth(selected) || month); setFileName(file.name); setEditingBatchId(''); setSimpleLayout(selected.template?.simpleLayout === true)
    } catch (failure) { if (requestedScope === scope.current) { setImportError(failure instanceof Error ? failure.message : 'Unable to read this file.'); setSheets([]) } }
    finally { if (requestedScope === scope.current) setBusy(false) }
  }
  const uploadFiles = async (files: File[]) => {
    if (files.length === 1) return upload(files[0])
    if (files.length > 1 && separateLocationFiles) { setLocationFileQueue(files.slice(1)); await upload(files[0]); return }
    if (!canManage || !clientId || busy || !files.length) return
    const requestedScope = scope.current
    setBusy(true); setImportError(''); setMappingNotice('')
    try {
      originalFiles.current = []
      const parts = []
      if (files.length > 50) throw new Error('Choose up to 50 salary workbooks.')
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Choose the salary month before combining location workbooks.')
      for (const file of files) {
        const captured = await captureWorkbook(file), parsed = captured.sheets, selected = suggestPayslipWorksheet(parsed)
        if (requestedScope !== scope.current) return
        if (!selected) throw new Error(`${file.name}: a salary sheet with employee name and net pay is required. Review this workbook separately.`)
        if (parsed.some(s => s.template && s.template.clientId !== clientId)) throw new Error(`${file.name} belongs to another client.`)
        const headers = payslipHeaders(selected.sheet, selected.headerRow), nextSignature = await payslipHeaderSignature(headers)
        const saved = await getExcelPayslipProfile(clientId, nextSignature)
        if (requestedScope !== scope.current) return
        const columns = saved.ok && saved.data?.headerSignature === nextSignature && Array.isArray(saved.data.columns) && saved.data.columns.length === headers.length && saved.data.columns.every((c, i) => c.columnIndex === i && c.sourceHeader === headers[i] && payslipColumnKinds.some(k => k.value === c.kind))
          ? saved.data.columns : defaultPayslipMapping(headers, selected.sheet, selected.headerRow)
        parts.push({ fileName: file.name, ...selected, columns })
      }
      const combined = consolidatePayslipWorkbooks(parts, clientId, month)
      originalFiles.current = files
      setSourceParts(parts); setReviewSourceSplits(false)
      setDependencyBooks([]); setDependencyRootKey(''); setDependencyMappings([]); setReviewedCaptureKey(''); setReferenceOnly(false)
      newLocationImportId.current = crypto.randomUUID().replaceAll('-', ''); setImportLocationLabel('Combined locations')
      setSheets([combined]); setSheetName(combined.name); setHeaderRow(1); setFileName(`Combined salary - ${files.length} workbooks.xlsx`); setEditingBatchId(''); setSimpleLayout(true)
      setMappingNotice(`${files.length} salary workbooks combined for review. Source files and Excel rows are retained. Review blank amounts, duplicates and employee matching before saving.`)
    } catch (failure) { if (requestedScope === scope.current) setImportError(failure instanceof Error ? failure.message : 'Unable to combine these workbooks.') }
    finally { if (requestedScope === scope.current) setBusy(false) }
  }
  const reviewSplitSources = (confirmed: boolean) => {
    try {
      const combined = consolidatePayslipWorkbooks(sourceParts, clientId, month, confirmed)
      setSheets([combined]); setReviewSourceSplits(confirmed)
      setMappingNotice(confirmed ? 'Source payroll units confirmed for separate slips. Original work locations remain unchanged; matching identity and split attendance are still required.' : 'Separate source-unit slips are not approved. Duplicate employee checks remain enabled.')
    } catch (failure) { setImportError(failure instanceof Error ? failure.message : 'Unable to review source payroll units.') }
  }
  const patchColumn = (index: number, patch: Partial<PayslipColumn>) => setColumns(current => current.map(column => column.columnIndex === index ? { ...column, ...patch } : column))
  const suggestMapping = async () => {
    if (!sheet || !clientId || mappingBusy || busy || !canManage) return
    const controller = new AbortController(), requestedClient = clientId
    suggestionRequest.current?.abort(); suggestionRequest.current = controller
    const baseline = defaultPayslipMapping(headers, sheet, headerRow)
    const currentBlankSuggestion = applySuggestedPayslipBlankAmounts(sheet, headerRow, columns, imported.excludedRows)
    const blankNotice = (suggestion: typeof currentBlankSuggestion) => suggestion.blankCellCount
      ? ` Literal blanks treated as zero in ${suggestion.zeroedColumns.map(item => excelColumnLetter(item.columnIndex)).join(', ')} (${suggestion.blankCellCount} cells). Existing amounts and formulas are unchanged; formula errors and missing results still need review.` : ''
    // Apply the requested deterministic rule immediately, including when AI is unavailable.
    setColumns(currentBlankSuggestion.columns)
    setMappingNotice(`Reviewing column roles.${blankNotice(currentBlankSuggestion)}`)
    setSuggesting(true); setImportError(''); setMappingReview([])
    try {
      const result = await suggestExcelPayslipMapping(clientId, buildPayslipMappingEvidence(sheet, headerRow, baseline, templateId, imported.excludedRows, sheets), controller.signal)
      if (controller.signal.aborted || suggestionRequest.current !== controller || currentClient.current !== requestedClient) return
      const suggestion = result.data
      if (!result.ok || !suggestion || suggestion.columns.length !== baseline.length || suggestion.columns.some((c, i) => c.columnIndex !== i || !payslipColumnKinds.some(k => k.value === c.kind))) {
        setMappingNotice(`AI suggestions are temporarily unavailable. Current column roles and labels are unchanged.${blankNotice(currentBlankSuggestion)}`)
        return
      }
      if (suggestion.method === 'rules') {
        setMappingNotice(`AI is temporarily unavailable. Current column roles and labels are unchanged.${blankNotice(currentBlankSuggestion)}`)
        return
      }
      // Restore local source headings; the request used redacted metadata, not original identifiers/cell values.
      const mappedColumns = suggestion.columns.map((column, index) => {
        const component = template?.components.find(c => c.id === column.componentId)
        const current = columns[index]
        return { ...baseline[index], kind: column.kind,
          ...(current?.kind === column.kind && isPayslipAmountKind(column.kind) && current.blankAsZero !== undefined ? { blankAsZero: current.blankAsZero } : {}),
          ...(component ? { componentId: component.id, label: component.name } : {}) }
      })
      const mappedBlankSuggestion = applySuggestedPayslipBlankAmounts(sheet, headerRow, mappedColumns, imported.excludedRows)
      setColumns(mappedBlankSuggestion.columns)
      setMappingReview(suggestion.reviewColumnIndexes)
      setMappingNotice(`${suggestion.message}${blankNotice(mappedBlankSuggestion)}${suggestion.method === 'ai' ? ` Model: ${suggestion.model}. ${suggestion.references.length} reference sections used.` : ''}${suggestion.reviewColumnIndexes.length ? ` Review columns: ${suggestion.reviewColumnIndexes.map(excelColumnLetter).join(', ')}.` : ''}`)
    } finally {
      if (suggestionRequest.current === controller) { setSuggesting(false); suggestionRequest.current = null }
    }
  }
  const supplyDependencyFiles = async (files: File[]) => {
    if (!canManage || !clientId || busy || !dependencyBooks.length || !files.length) return
    const requestedScope = scope.current, requestedBatch = batchSequence.current
    setBusy(true); setImportError('')
    try {
      if (files.length + dependencyBooks.length > 20) throw Error('Use at most 20 supplied workbooks.')
      const additions: CapturedWorkbook[] = []
      for (const file of files) additions.push(await captureWorkbook(file))
      if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return
      if (additions.some(b => b.sheets.some(s => s.template && s.template.clientId !== clientId))) throw Error('A supplied dependency belongs to another client.')
      setDependencyBooks(current => [...new Map([...current, ...additions.map(b => ({ ...b, originalId: current.find(c => c.key === b.key)?.originalId }))].map(b => [b.key, b])).values()])
      originalFiles.current = [...new Set([...originalFiles.current, ...files])]
      setReviewedCaptureKey(''); setReferenceOnly(false)
    } catch (failure) { if (requestedScope === scope.current && requestedBatch === batchSequence.current) setImportError(failure instanceof Error ? failure.message : 'Dependency file could not be captured.') }
    finally { if (requestedScope === scope.current && requestedBatch === batchSequence.current) setBusy(false) }
  }
  const saveBatch = async (correctedSheet?: PayslipSheet) => {
    if (!canManage || !clientId || busy || mappingBusy || !templatesReady) return false
    const failSave=(message:string)=>{setImportError(message);toast.error(message);return false}
    if (!editingBatchId && !supportsLocationBatches) return failSave('Update the API before saving an independent location batch. Existing batches were retained.')
    if (clients.find(client => client.id === clientId)?.atomicMappingSaveSupported !== true) return failSave('Update the API to save payslips and their mapping together, then refresh and retry. No batch was saved.')
    if (!signature) return failSave('Wait for the column mapping to load before saving.')
    const progress=(saveStage:string)=>setSimpleLayout(value=>({...typeof value==='boolean'?{simpleLayout:value}:value,saveStage}))
    const source = correctedSheet || sheet
    const preview = correctedSheet ? buildExcelPayslipRows({ ...correctedSheet, ...(correctedSheet.template ? { template: { ...correctedSheet.template, month } } : {}) }, headerRow, columns, excludedRows) : imported
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return failSave('Choose the salary month from the source before saving.')
    if (preview.issues.length || !preview.rows.length) return failSave(preview.issues[0]?.message || 'Resolve the import issues before saving this batch.')
    if (templateId && !template) return failSave('Choose an available existing template, or select Use uploaded Excel in More import options.')
    let capture: Partial<WorkbookCaptureFields> = {}
    if (source && dependencyBooks.length) {
      try {
        const report = collectWorkbookDependencies(source, dependencyRootKey, dependencyBooks, dependencyMappings, columns, headerRow, preview.excludedRows)
        if (!report.fields) throw Error(report.issues[0] || 'Original dependency capture is unavailable.')
        const reviewed = workbookSourcesConfirmed(report, reviewedCaptureKey)
        if (!reviewed && !referenceOnly) throw Error('Confirm the linked Excel sheets above before saving. If a separate source file is missing, add it in Formula source details. Saving amounts only is an advanced option that keeps payroll setup blocked.')
        capture = { ...report.fields, dependencyReviewStatus: reviewed ? 'Reviewed' : 'ReferenceOnly' }
      } catch (failure) { return failSave(failure instanceof Error ? failure.message : 'Review dependency capture.') }
    }
    const requestedScope = scope.current, requestedBatch = batchSequence.current
    setBusy(true); setImportError('')
    progress('Preparing your batch for saving...')
    try {
    if (importOptions.employeeCodeGeneration) {
      const capability = await getPayslipEmployeeCodeOptions(clientId)
      if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return false
      if (!capability.ok || !validPayslipCodeOptions(capability.data)) return failSave('The running API cannot confirm the selected employee-code format. No original or batch was saved. Start the updated API and retry.')
    }
    const result = await saveBatchWithOriginalWorkbooks(clientId, { id: editingBatchId || newLocationImportId.current, createLocationBatch: !editingBatchId,
      locationBatch: !editingBatchId || batch?.locationBatch, locationLabel: importLocationLabel.trim() || fileName,
      parentBatchId: editingBatchId || undefined, month, sourceFileName: fileName, sheetName, headerRow, simpleLayout: importOptions.simpleLayout, employeeCodeGeneration: importOptions.employeeCodeGeneration, salaryTemplateId: templateId || undefined, salaryTemplateName: template?.name, mappingProfile: { headerSignature: signature, columns, salaryTemplateId: templateId || undefined }, rows: preview.rows.map(row => ({ ...row, id: crypto.randomUUID() })), calculationSource: source ? { ...buildPayslipCalculationSource(source, headerRow, columns, preview.excludedRows), ...(editingBatchId ? editingCalculation.current : {}), ...capture } : undefined }, originalFiles.current, retainedOriginals.current, () => requestedScope === scope.current && requestedBatch === batchSequence.current, progress)
    if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return false
    if (!result.ok || !result.data) return failSave(result.error || 'Unable to save this batch. Check saved payslips before retrying an interrupted request.')
    setBusy(false)
    setBatch(result.data); setHistory(current => [batchSummary(result.data!), ...current.filter(item => item.id !== result.data!.id)]); rememberBatch(result.data.id, result.data); setSelectedIds([]); setImportOpen(false); setNotice(`${result.data.rows.length} payslips and their mapping saved. This mapping will also be used for this client's next import with the same headings.`)
    setWarningsOpen(false); setCorrection(null); setReview(null)
    if (locationFileQueue.length) {
      const [next, ...remaining] = locationFileQueue; setLocationFileQueue(remaining); setImportOpen(true); await upload(next)
    }
    return true
    } catch(failure) { return failSave(failure instanceof Error ? failure.message : 'Saving failed. Check saved payslips before retrying.') }
    finally { if(requestedScope===scope.current&&requestedBatch===batchSequence.current){setBusy(false);progress('')} }
  }
  const openHistoryBatch = async (id: string, fromLink = false, configurePayroll = false) => {
    if (busy && !fromLink) return
    const requestedClient = clientId
    const token = ++batchSequence.current
    setBusy(true); setLoading(true); setError('')
    const result = await getExcelPayslipBatch(requestedClient, id)
    if (currentClient.current !== requestedClient || token !== batchSequence.current) return
    setBusy(false); setLoading(false)
    if (result.ok && result.data) { setBatch(result.data); rememberBatch(result.data.id, result.data); setSelectedIds([]); setHistoryOpen(false); setNotice(''); if (configurePayroll) setSetupRows(result.data.rows.map(row => row.id)) }
    else setError(result.error || 'Unable to open this saved batch.')
  }
  const refreshBatchHistory = async (includeRetained = showRetainedVersions) => {
    const requestedClient = clientId, requestedScope = scope.current
    setHistoryLoading(true)
    const result = await getExcelPayslipHistory(requestedClient, includeRetained)
    if (requestedClient !== currentClient.current || requestedScope !== scope.current) return
    if (result.ok) { setHistory(result.data); setClients(current => current.map(client => client.id === requestedClient ? { ...client, hasSavedBatch: result.data.length > 0 } : client)) }
    else setError(result.error || 'Unable to load saved payslips.')
    setHistoryLoading(false)
  }
  const consolidationChanged = async (canonicalBatchId: string, restored = false) => {
    const requestedClient = clientId
    setConsolidationRevision(value => value + 1)
    await refreshBatchHistory()
    if (requestedClient !== currentClient.current) return
    await openHistoryBatch(canonicalBatchId)
    if (requestedClient === currentClient.current) setNotice(restored ? 'Consolidation undone. Separate saved versions are visible again; original formulas and history remain unchanged.' : 'One working batch retained. Original formulas and earlier mail/payroll source versions remain unchanged in retained history.')
  }
  useEffect(() => {
    const previous = lastLink.current
    lastLink.current = { clientId, batchId: linkedBatchId, reviewSetup: linkedSetupReview }
    if (clientId && linkedBatchId && previous.clientId === clientId && (previous.batchId !== linkedBatchId || linkedSetupReview && !previous.reviewSetup)) void openHistoryBatch(linkedBatchId, true, linkedSetupReview && canConfigurePayroll)
    // A new client loads its link in the scope effect; only a new same-client link loads here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, linkedBatchId, linkedSetupReview])
  const exportTemplate = async () => {
    if (!batch || batch.clientId !== clientId || busy || inFlight.current) return
    const selectedBatch = batch, requestedClient = clientId
    inFlight.current = true; setBusy(true); setError(''); setNotice(''); setExportWarnings([])
    try {
      const result = await getExcelPayslipCalculation(requestedClient, selectedBatch.id)
      if (currentClient.current !== requestedClient) return
      if (!result.ok || !result.data) throw new Error(result.error || 'Import the original salary workbook once to save its formulas before exporting a template.')
      setExportWarnings(downloadExcelPayslipTemplate(selectedBatch, result.data))
      setNotice('Salary template exported. Keep existing employee codes; leave the code blank for a new employee. Recalculate and save in Excel, then import and select the salary month and location. A new import saves a separate batch; Edit mapping updates only the selected batch.')
    } catch (failure) { if (currentClient.current === requestedClient) setError(failure instanceof Error ? failure.message : 'Unable to export salary template.') }
    finally { inFlight.current = false; setBusy(false) }
  }
  const clearWarnings = async (selected: ExcelPayslipRow[], action: 'review' | 'restore') => {
    if (!canManage || !batch || batch.clientId !== clientId || importOpen || busy || inFlight.current || !selected.length) return
    if (selected.some(row => !row.warningReviewToken)) { setError('Refresh the saved batch before reviewing warnings.'); return }
    const requestedScope = scope.current, requestedBatch = batchSequence.current
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const result = await reviewExcelPayslipWarnings(clientId, batch.id, selected.map(row => ({ rowId: row.id, token: row.warningReviewToken! })), action)
      if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return
      if (!result.ok || !result.data) throw new Error(result.error || 'Unable to save the warning review. Refresh the batch and try again.')
      setBatch(result.data)
      setReview(current => current ? result.data!.rows.find(item => item.id === current.id) || null : null)
      setNotice(action === 'restore' ? 'Warnings restored. Source amounts are unchanged.' : `${selected.length} payslip warning reviews saved. Salary amounts and formulas are unchanged.`)
    } catch (failure) {
      if (requestedScope === scope.current && requestedBatch === batchSequence.current) setError(failure instanceof Error ? failure.message : 'Unable to save the warning review.')
    } finally {
      inFlight.current = false
      if (requestedScope === scope.current) setBusy(false)
    }
  }
  const reviewNegativeAmount = async (row: ExcelPayslipRow) => {
    if (!canManage || !batch || batch.clientId !== clientId || importOpen || busy || inFlight.current) return
    const requestedScope = scope.current, requestedBatch = batchSequence.current
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const result = await reviewExcelPayslipNegativeAmount(clientId, batch.id, row.id)
      if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return
      if (!result.ok || !result.data) throw new Error(result.error || 'Unable to save the negative amount review.')
      setBatch(result.data)
      setReview(current => current?.id === row.id ? result.data!.rows.find(item => item.id === row.id) || null : current)
      setNotice(`${row.employeeName}: negative source amount reviewed. Salary amounts and formulas are unchanged.`)
    } catch (failure) {
      if (requestedScope === scope.current) setError(failure instanceof Error ? failure.message : 'Unable to save the review.')
    } finally {
      inFlight.current = false
      if (requestedScope === scope.current) setBusy(false)
    }
  }
  const editMapping = async (id = batch?.id, correctSourceRow?: number | 'warnings') => {
    if (!canManage || !clientId || !id || busy || inFlight.current) return
    const requestedScope = scope.current, requestedBatch = batchSequence.current
    inFlight.current = true; setBusy(true); setError(''); setNotice(''); setExportWarnings([])
    try {
      const selectedBatch = batch?.id === id && batch.clientId === clientId ? batch : (await getExcelPayslipBatch(clientId, id)).data
      if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return
      if (!selectedBatch || selectedBatch.clientId !== clientId) throw new Error('Unable to open this saved batch for editing.')
      const result = await getExcelPayslipCalculation(clientId, selectedBatch.id)
      if (requestedScope !== scope.current || requestedBatch !== batchSequence.current) return
      if (!result.ok || !result.data) throw new Error(result.error || 'This batch has no saved worksheet. Import the original salary workbook to change its mapping.')
      const editable = buildEditablePayslipSheet(selectedBatch, result.data)
      if (typeof correctSourceRow === 'number' && !editable.rows.some(row => row.sourceRow === correctSourceRow)) throw new Error('The saved employee source row is unavailable. Re-import the original workbook to correct it.')
      const { sourceBatchId, attendanceColumnIndex, monthDaysCell } = result.data
      const { captureVersion, workbookKey, completeSheetCapture, dependencyReviewStatus, workbookFiles, dependencySheets, externalMappings } = result.data
      editingCalculation.current = { sourceBatchId, attendanceColumnIndex, monthDaysCell, captureVersion, workbookKey, completeSheetCapture, dependencyReviewStatus, workbookFiles, dependencySheets, externalMappings }
      setDependencyBooks(restoreCapturedWorkbooks(result.data, editable)); setDependencyRootKey(workbookKey || ''); setDependencyMappings(externalMappings || []); setReviewedCaptureKey(''); setReferenceOnly(dependencyReviewStatus === 'ReferenceOnly')
      originalFiles.current = []
      setSheets([editable]); setSheetName(editable.name); setHeaderRow(editable.template.headerRow)
      setMonth(selectedBatch.month); setFileName(selectedBatch.sourceFileName); setEditingBatchId(selectedBatch.id); setSimpleLayout({ simpleLayout: selectedBatch.simpleLayout === true, employeeCodeGeneration: selectedBatch.employeeCodeGeneration })
      setImportLocationLabel(selectedBatch.locationLabel || selectedBatch.sourceFileName); setLocationFileQueue([])
      setImportError(''); setHistoryOpen(false); setImportOpen(true)
      setWarningsOpen(false); setReview(null); setAction(null); setPdfUrl('')
      const warningSourceRows = correctSourceRow === 'warnings' ? selectedBatch.rows.filter(row => row.warnings.length).map(row => row.sourceRow) : undefined
      setCorrection(correctSourceRow === undefined ? null : { sheet: editable, columns: editable.template.columns, sourceRow: typeof correctSourceRow === 'number' ? correctSourceRow : warningSourceRows?.[0] || 0, sourceRows: warningSourceRows, clientId })
    } catch (failure) {
      if (requestedScope === scope.current && requestedBatch === batchSequence.current) setError(failure instanceof Error ? failure.message : 'Unable to open the saved mapping.')
    } finally { inFlight.current = false; if (requestedScope === scope.current && requestedBatch === batchSequence.current) setBusy(false) }
  }
  const correctRow = (row: ExcelPayslipRow) => {
    if (!canManage || busy) return
    if (!importOpen || !sheet) { void editMapping(batch?.id, row.sourceRow); return }
    const prepared = { ...sheet, template: { version: 1 as const, clientId, sourceBatchId: sheet.template?.sourceBatchId || '', month, headerRow, columns, excludedSourceRows: excludedRows, salaryTemplateId: templateId, simpleLayout: importOptions.simpleLayout, warnings: sheet.template?.warnings || [] } }
    setReview(null); setImportError(''); setCorrection({ sheet: prepared, columns, sourceRow: row.sourceRow, clientId })
  }
  const saveCorrection = async (edits: Record<number, string | null>, calculated?: PayslipSheet) => {
    if (!correction || correction.clientId !== clientId || !canManage || busy || mappingBusy || !templatesReady) return
    try {
      if (calculated) { await saveBatch(calculated); return }
      const updated = correctPayslipAmounts(correction.sheet, correction.sourceRow, correction.columns, edits)
      if (updated.changed) await saveBatch(updated.sheet)
    } catch (failure) { setImportError(failure instanceof Error ? failure.message : 'Unable to save corrected amounts.') }
  }
  const initializeAction = (kind: Action['kind'], rowIds: string[], initialEmailMode: 'Individual' | 'Combined') => {
    setNextEmailMode(null); setActionMailJob(null)
    setExcludedRecipientIds([]); setExcludeMissingRecipients(true); setResendFilteredIds(null); setAcknowledgeResend(false)
    setAction({ kind, rowIds }); setAcknowledgeWarnings(false); setAmountDecimalPlaces(0); setSendMode(initialEmailMode); setRequestMissingEmails(false); setAttachRequestPayslips(false); pendingEmailRequest.current = null; setCombinedEmail(''); setEmailOverrides({}); setActionError(''); setPdfUrl(''); setDelivery([]); setSendProgress(''); setPendingSendIds([]); pendingJobRequest.current = null
  }
  const beginAction = (kind: Action['kind'], rowIds: string[]) => {
    if (!batch || !rowIds.length || busy) return
    rowIds = rowIds.filter(id => eligibleRows.some(row => row.id === id))
    if (!rowIds.length) return
    if (kind === 'send' && (!canManage || !emailStatus.ready)) return
    const hasCoordinatorCopy = rowIds.some(id => emailStatus.statuses.get(id)?.recipientDeliveries?.some(item => item.mode === 'Combined'))
    const initialEmailMode = nextEmailMode ?? (hasCoordinatorCopy ? 'Individual' : 'Combined')
    initializeAction(kind, rowIds, initialEmailMode)
  }
  const beginCorrectedResend = async () => {
    if (!canManage || !supportsCorrectedResend || !batch || batch.clientId !== clientId || busy || loading || inFlight.current) return
    const requestedClient = clientId, requestedBatch = batch.id, requestScope = scope.current
    const initiallySelected = new Set(validSelection.length ? validSelection : visibleRows.map(row => row.id))
    inFlight.current = true; setBusy(true); setError('')
    try {
      const fresh = await getExcelPayslipBatch(requestedClient, requestedBatch, true)
      if (requestScope !== scope.current || currentClient.current !== requestedClient) return
      if (!fresh.ok || !fresh.data || fresh.data.clientId !== requestedClient || fresh.data.id !== requestedBatch)
        return setError(fresh.error || 'Unable to refresh Employee Master details. Reopen the saved batch before resending.')
      const ids = fresh.data.rows.filter(row => !row.employment?.blockedForMonth).map(row => row.id)
      if (!ids.length) return setError('No employees in this batch are eligible for a corrected payslip.')
      setBatch(fresh.data)
      initializeAction('resend-corrected', ids, 'Individual')
      setExcludedRecipientIds(ids.filter(id => !initiallySelected.has(id)))
      emailStatus.refresh()
    } finally {
      inFlight.current = false
      if (requestScope === scope.current) setBusy(false)
    }
  }
  const downloadBlob = (blob: Blob) => {
    const url = URL.createObjectURL(blob), anchor = document.createElement('a')
    anchor.href = url; anchor.download = `payslips-${batch?.month || 'batch'}-${actionRows.length}.pdf`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const createPdf = async () => {
    if (!batch || !action || needsAck || inFlight.current || !actionRows.length) return
    inFlight.current = true; setBusy(true); setActionError('')
    try {
      const result = await getExcelPayslipPdf(clientId, batch.id, { rowIds: action.rowIds, includeSeal: false, acknowledgeWarnings, amountDecimalPlaces })
      if (!result.ok || !result.data) return setActionError(result.error || 'Unable to create PDF.')
      if (action.kind === 'download') downloadBlob(result.data)
      setPdfUrl(URL.createObjectURL(result.data))
    } finally { inFlight.current = false; setBusy(false) }
  }
  const send = async () => {
    if (requestingEmailIds) {
      if (!canManage || !batch || inFlight.current || !emailRequestRows.length) return
      if (attachRequestPayslips && needsAck) return setActionError('Review and acknowledge the payslip warnings before attaching salary PDFs.')
      if (!emailValid(combinedEmail.trim())) return setActionError('Enter a valid recipient email for the request.')
      const request = pendingEmailRequest.current || { requestId: crypto.randomUUID(), rowIds: emailRequestRows.map(row => row.id), email: combinedEmail.trim(),
        attachPayslips: attachRequestPayslips, includeSeal: false, amountDecimalPlaces, acknowledgeWarnings }
      pendingEmailRequest.current = request
      const requestScope = scope.current
      inFlight.current = true; setBusy(true); setActionError('')
      try {
        const result = await requestExcelPayslipEmailIds(clientId, batch.id, request)
        if (requestScope !== scope.current) return
        if (!result.ok || !result.data) return setActionError(`${result.error || 'Unable to confirm the request.'} Retry uses the same reference to avoid duplicate mail.`)
        pendingEmailRequest.current = null; setAction(null)
        setNotice(`Email IDs requested for ${result.data.employeeCount} employee(s) from ${result.data.email}.${result.data.includesPayslips ? ' Their salary slips are included as one combined PDF.' : ''} Track request #${result.data.queueId} in Notifications. Personal employee email delivery remains unsent.`)
        window.dispatchEvent(new Event('hrms:actions-changed'))
      } finally { inFlight.current = false; if (requestScope === scope.current) setBusy(false) }
      return
    }
    if (!canManage || !batch || !action || needsAck || inFlight.current || !selectedMailRows.length && !(resendingCorrected && pendingJobRequest.current)) return
    if (resendingCorrected && !supportsCorrectedResend) return setActionError('Update the API before resending corrected payslips. No email was queued.')
    if (resendingCorrected && (!acknowledgeResend && !pendingJobRequest.current?.acknowledgeResend || sendMode !== 'Individual')) return setActionError('Acknowledge the corrected individual-payslip resend before sending.')
    if (sendMode === 'Combined' && !emailValid(combinedEmail.trim())) return setActionError('Enter a valid recipient email for the combined PDF.')
    if (sendMode === 'Individual' && actionRows.length === 1 && missingEmailRows.length) return setActionError('Enter a valid email before sending this payslip. PDF preview and download remain available.')
    const handledIds = new Set(delivery.filter(item => item.status !== 'Error').map(item => item.rowId))
    const eligibleIds = selectedMailRows.map(row => row.id).filter(id => !handledIds.has(id) && canEmailRow(id, sendMode, combinedEmail))
    if (!eligibleIds.length && !pendingJobRequest.current) return setActionError(resendingCorrected ? 'No recipients are currently eligible for a corrected resend. Refresh email status and review the blocked rows.' : 'No unsent payslips remain in this selection. Refresh email status to check delivery progress.')
    const request = pendingJobRequest.current || {
      rowIds: eligibleIds, includeSeal: false, acknowledgeWarnings, amountDecimalPlaces, mode: sendMode, email: combinedEmail.trim(),
      emailOverrides: resendingCorrected ? {} : Object.fromEntries(Object.entries(emailOverrides).filter(([id]) => eligibleIds.includes(id)).map(([id, value]) => [id, value.trim()])),
      requestId: crypto.randomUUID(),
      ...(resendingCorrected ? { resendCorrected: true, acknowledgeResend: true } : {}),
    }
    const requestScope = scope.current
    pendingJobRequest.current = request
    inFlight.current = true; setBusy(true); setActionError(''); setSendProgress('Queuing payslips...')
    try {
      const result = await startExcelPayslipMailJob(clientId, batch.id, request)
      const purposeVerified = !request.resendCorrected || result.data?.job.resendCorrected === true
      if (result.ok && result.data && purposeVerified) window.dispatchEvent(new Event('hrms:actions-changed'))
      if (requestScope !== scope.current) return
      if (!result.ok || !result.data || !purposeVerified) {
        setPendingSendIds(request.rowIds)
        setActionError(`${!purposeVerified && result.data ? 'The corrected resend purpose could not be confirmed.' : result.error || 'The email job could not be confirmed.'} Retry keeps the same request reference. If it was already accepted, the saved job is returned without queuing duplicate mail.`)
        return
      }
      pendingJobRequest.current = null; setPendingSendIds([])
      setDelivery(current => [...current.filter(item => !request.rowIds.includes(item.rowId)), ...result.data!.items])
      setActionMailJob(result.data.job)
      chooseMailJob(result.data.job.id)
      setNotice('')
    } finally {
      inFlight.current = false
      if (requestScope === scope.current) { setBusy(false); setSendProgress(''); emailStatus.refresh() }
    }
  }

  return <section className="excel-payslips excel-payslip-workspace recruitment-viewport" aria-label="Excel payslips workspace">
    <ExcelPayslipWarnings rows={batch?.clientId === clientId ? batch.rows : []} open={warningsOpen} busy={busy} canManage={canManage} error={error} onClose={() => { if (!busy) setWarningsOpen(false) }} onReview={setReview} onCorrect={correctRow} onMapping={() => void editMapping()} onBulkCorrect={() => void editMapping(batch?.id, 'warnings')} onReviewNegative={row => void reviewNegativeAmount(row)} onClearWarnings={(selected, action) => void clearWarnings(selected, action)} />
    {batch?.clientId === clientId && setupRows && <ExcelPayrollSetup key={`setup:${clientId}:${batch.id}:${[...setupRows].sort().join(',')}`} clientId={clientId} batch={batch} rowIds={setupRows} onClose={() => setSetupRows(null)} onApplied={result => { setTemplatesReady(false); setNotice(`Payroll setup saved: ${result.createdCount} employees created, ${result.updatedCount} updated. Verify Employee simulation before running payroll.`) }} />}
    {batch?.clientId === clientId && <ExcelPayslipMonthTools key={`month-tools:${clientId}:${batch.id}`} clientId={clientId} batch={batch} history={history} canManage={canManage && supportsLocationBatches} open={monthTools} onClose={() => setMonthTools(null)} onBusy={setBusy} onSaved={saved => { setBatch(saved); setHistory(current => [batchSummary(saved), ...current.filter(item => item.id !== saved.id)]); rememberBatch(saved.id, saved); setSelectedIds([]); setNotice(`${saved.month} saved payslips updated.`) }} />}
    <PageHeaderPortal slot="excel-payslips-client-controls">{fixedClientId && clientId === fixedClientId ? <Tag color="blue" className="excel-payslip-history-client" aria-label="Excel payslips client"><ClientOptionLabel choice={clientChoice(clients.find(client => client.id === clientId) || { id: clientId, name: clientName })} selected /></Tag> : <Select aria-label="Excel payslips client" className="app-search-select" allowClear {...clientSelectProps(clients.map(client => ({ ...clientChoice(client), available: client.hasSavedBatch === true, hint: client.hasSavedBatch === true ? 'Saved batch' : undefined })))} value={clientId || undefined} loading={clientsLoading} disabled={busy || clientsLoading} placeholder="Select client first" onChange={chooseClient} style={{ width: 240, maxWidth: '100%' }} />}</PageHeaderPortal>
    <PageHeaderPortal slot="excel-payslips-view-controls"><ViewMenu aria-label="Excel payslips view" options={['Table', 'Cards']} value={view} onChange={value => setView(value as 'Table' | 'Cards')} /></PageHeaderPortal>
    <PageHeaderPortal slot="excel-payslips-page-controls"><Space wrap className="excel-payslip-header-actions">
      {savedScopeControls()}
      <Tooltip title="Choose a saved batch for this client, salary month and location"><Button aria-label="Saved payslips" icon={<FolderOpenOutlined />} disabled={!clientId || busy} onClick={() => setHistoryOpen(true)}><span className="excel-payslip-action-label">Saved payslips</span></Button></Tooltip>
      <Button aria-label="All clients selected-scope overview" disabled={busy} onClick={() => setOverviewOpen(true)}>All clients / selected batches</Button>
      {canConfigurePayroll && <Tooltip title="Review Master setup for this saved batch or the selected employee rows"><Button aria-label="Configure payroll" disabled={!batch?.rows.length || busy || loading} onClick={() => setSetupRows(validSelection.length ? [...validSelection] : batch!.rows.map(row => row.id))}>Configure payroll{validSelection.length ? ` (${validSelection.length})` : ''}</Button></Tooltip>}
      {canManageEmployees && <Tooltip title="Select rows matched to active Employee Master records. Review ambiguous or unmatched identities before marking an exit."><span><EmployeeResignationAction key={`${clientId}:${batch?.id}`} clientId={clientId} employees={exitEmployees} disabled={busy || loading} onSaved={async () => { if (batch) await openHistoryBatch(batch.id); emailStatus.refresh() }} /></span></Tooltip>}
      {canManage && <Tooltip title={clientId ? supportsLocationBatches ? 'Import spreadsheet' : 'Update API to save independent location batches' : 'Select a client before importing a spreadsheet'}><Button aria-label="Import spreadsheet" type="primary" icon={<UploadOutlined />} disabled={!clientId || !supportsLocationBatches || loading || busy} onClick={() => { if (!clientId || !supportsLocationBatches) return; setLocationFileQueue([]); setImportLocationLabel(''); newLocationImportId.current = crypto.randomUUID().replaceAll('-', ''); setEditingBatchId(''); setSheets([]); setSourceParts([]); setReviewSourceSplits(false); setFileName(''); setSimpleLayout(false); setImportOpen(true); setImportError(''); setExportWarnings([]) }}><span className="excel-payslip-action-label">Import spreadsheet</span></Button></Tooltip>}
      <Tooltip title={validSelection.length ? `PDF selected (${validSelection.length})` : 'PDF all'}><Button aria-label={validSelection.length ? `PDF selected (${validSelection.length})` : 'PDF all'} icon={<FilePdfOutlined />} disabled={busy || !(validSelection.length ? eligibleRows.some(row => validSelection.includes(row.id)) : eligibleRows.length)} onClick={() => beginAction('download', validSelection.length ? validSelection : eligibleRows.map(row => row.id))}><span className="excel-payslip-action-label">{validSelection.length ? `PDF selected (${validSelection.length})` : 'PDF all'}</span></Button></Tooltip>
      {canManage && <Tooltip title={validSelection.length ? `Email selected (${emailTargets.length})` : `Email batch (${emailTargets.length})`}><Button aria-label={validSelection.length ? `Email selected (${emailTargets.length})` : `Email batch (${emailTargets.length})`} icon={<SendOutlined />} disabled={!emailTargets.length || busy} onClick={() => beginAction('send', emailTargets)}><span className="excel-payslip-action-label">{validSelection.length ? `Email selected (${emailTargets.length})` : `Email batch (${emailTargets.length})`}</span></Button></Tooltip>}
      {batch?.clientId === clientId && <Dropdown menu={{ items: [
        ...(canManage ? [{ key: 'bulk-update', label: supportsBulkUpdate ? 'Update from Excel' : 'Update from Excel (update API)', icon: <UploadOutlined />, disabled: !supportsBulkUpdate || busy || loading || !rows.length, onClick: () => { if (supportsBulkUpdate) { setError(''); setBulkUpdateBatch(batch.id) } } }] : []),
        ...(canManage ? [{ key: 'email-updates', label: 'Import email updates', icon: <UploadOutlined />, disabled: busy || loading, onClick: () => { setEmailUpdatesDraft(undefined); setEmailUpdatesBatch(batch.id) } }] : []),
        ...(canManage ? [{ key: 'resend-corrected', label: supportsCorrectedResend ? 'Resend corrected payslips' : 'Resend corrected payslips (update API)', icon: <SendOutlined />, disabled: !supportsCorrectedResend || busy || loading || !rows.length || !emailStatus.ready, onClick: () => void beginCorrectedResend() }] : []),
        { key: 'export-template', label: 'Export salary template', icon: <DownloadOutlined />, disabled: busy || loading, onClick: () => void exportTemplate() },
        ...(hasReviewedSourceParts ? [{ key: 'source-reconciliation', label: showingEmployeeSummary ? 'Back to payslips' : 'Source reconciliation', disabled: busy || loading, onClick: () => { setEmployeeRowsView(showingEmployeeSummary ? 'Payslips' : 'Source reconciliation'); setSelectedIds([]) } }] : []),
        ...(canManage ? [{ key: 'edit-mapping', label: 'Edit mapping', icon: <EditOutlined />, disabled: busy || loading, onClick: () => void editMapping() },
          { key: 'create-month', label: 'Create another month', disabled: busy || loading, onClick: () => setMonthTools('calculate') }] : []),
        { key: 'variance', label: 'Previous-month variance', disabled: busy || loading, onClick: () => setMonthTools('variance') }
      ] }}><Button aria-label="More payslip actions">More <DownOutlined /></Button></Dropdown>}
    </Space></PageHeaderPortal>
    {error && <Alert type="error" showIcon message={error} />}
    {!!clientId && !supportsLocationBatches && <Alert type="info" showIcon message="Update the API to import separate location batches. Saved payslips remain available." />}
    {!clientsLoading && hasLinkedClient && !clientId && <Alert type="error" showIcon message="This batch's client is not available in your access scope." action={<Button onClick={() => chooseClient(undefined)}>Choose a client</Button>} />}
    {notice && <Alert type="success" showIcon closable message={notice} />}
    {canManage && supportsBulkUpdate && batch?.clientId === clientId && bulkUpdateBatch === batch.id && <ExcelPayslipBatchUpdate key={`update:${clientId}:${batch.id}`} batch={batch} onClose={() => setBulkUpdateBatch('')} onBusy={setBusy} onSaved={result => {
      setBatch(result.batch); setHistory(current => current.map(item => item.id === result.batch.id ? batchSummary(result.batch) : item)); setBulkUpdateBatch(''); emailStatus.refresh(); setNotice(`${result.appliedChanges} reviewed changes saved in this batch; ${result.updatedEmployees} Employee Master records updated. No email was sent.`)
    }} />}
    {canManage && batch?.clientId === clientId && emailUpdatesBatch === batch.id && <ExcelPayslipEmailUpdates key={`${clientId}:${batch.id}`} batch={batch} initial={emailUpdatesDraft?.batchId === batch.id ? emailUpdatesDraft : undefined} onClose={() => setEmailUpdatesBatch('')} onBusy={setBusy} onSaved={(saved, changed) => {
      setBatch(saved); setEmailUpdatesBatch(''); emailStatus.refresh(); setNotice(`${changed} email(s) saved in this batch. Salary and existing delivery history are unchanged. No mail was sent.`)
    }} />}
    {rows.some(row => row.employment?.blockedForMonth) && <Alert type="info" showIcon message="Rows after employment ended are retained for source history. Their new payslip and email actions are disabled for this month." />}
    {rows.some(row=>row.masterDetails?.salary?.status==='Review required')&&<Alert type="warning" showIcon message="Current Master salary needs review" description="A linked salary input or rule changed, but its current calculation needs attention. Open the employee details to review the reason before generating or sending a PDF." />}
    {!!exportWarnings.length && <Alert type="warning" showIcon closable message="Review the exported template" description={templateWarningSummary(exportWarnings)} afterClose={() => setExportWarnings([])} />}
    {batch?.clientId === clientId && progressVisible && <ExcelPayslipMailProgress jobs={mailJobs.jobs} selectedId={linkedMailJobId || preferredMailJob} onSelect={chooseMailJob} loading={mailJobs.loading} error={mailJobs.error} onRefresh={mailJobs.refresh} expanded={progressExpanded} onToggle={() => setProgressExpanded(value => !value)} onHide={() => setHiddenProgress(progressKey)} />}
    {batch && <div className="excel-payslip-summary excel-payslip-batch-bar"><div className="excel-payslip-batch-identity"><strong>{batch.month}</strong><span className="excel-payslip-batch-file" title={batch.sourceFileName}>{batch.sourceFileName}</span><Tag className="excel-payslip-batch-count">{rows.length} payslips</Tag>{rows.some(row => row.warnings.length) && <Button type="text" className="excel-payslip-warning-count" aria-label={`${rows.filter(row => row.warnings.length).length} payslips with warnings`} disabled={busy} onClick={() => { setError(''); setWarningsOpen(true) }}><Tag color="orange">{rows.filter(row => row.warnings.length).length} with warnings</Tag></Button>}</div><Space size={4}>{progressKey && !progressVisible && <Button size="small" aria-label="Show email progress" title="Show email progress" icon={<DownOutlined />} onClick={() => setHiddenProgress('')}><span className="excel-payslip-action-label">Show email progress</span></Button>}<Button size="small" aria-label="Close batch" icon={<CloseOutlined />} disabled={busy} onClick={closeBatch}>Close batch</Button></Space></div>}
    {batch?.clientId === clientId && batch.rows.some(row => row.warningReview) && <div className="excel-payslip-attendance-caption"><Button size="small" disabled={busy} onClick={() => { setError(''); setWarningsOpen(true) }}>Reviewed warnings ({batch.rows.filter(row => row.warningReview).length})</Button></div>}
    {batch?.clientId === clientId && <div className="excel-payslip-attendance-caption"><Tooltip title="Calendar days in this saved salary month. This does not set the payroll divisor or infer an employee's payable or joined/exited days."><Tag>Month days (calendar): {monthDays ?? 'Unavailable'}</Tag></Tooltip><span>Attendance below comes from this saved Excel batch. Other source days keep their original heading; present and payable days are shown separately.</span></div>}
    {rows.some(row=>row.masterDetails?.linked)&&<div className="excel-payslip-attendance-caption"><Tag color="blue">Master linked: {rows.filter(row=>row.masterDetails?.linked).length}</Tag><span>{rows.some(row=>row.masterDetails?.profileOnly)?'Employee profile, contact and bank details refresh automatically from Master. Profile links keep saved Excel salary amounts unchanged.':'Profile, contact, bank and CTC use Employee Master. Salary changes use the configured payroll rules and reviewed source days. Updates refresh automatically.'}</span></div>}
    {batch?.clientId === clientId && <ExcelPayslipConsolidationHistory key={`history:${clientId}:${batch.id}:${consolidationRevision}`} clientId={clientId} batchId={batch.id} rows={batch.rows} canManage={canManage && session?.user.permissions.includes('settings.manage') === true} onChanged={(id, restored) => { void consolidationChanged(id, restored) }} onRetainedSource={setRetainedSourceId} />}
    {showingEmployeeSummary && <Space wrap className="excel-payslip-table-tools"><Button size="small" disabled={busy} onClick={() => { setEmployeeRowsView('Payslips'); setSelectedIds([]) }}>Back to payslips</Button><span>Source reconciliation</span></Space>}
    {!!rows.length && !showingEmployeeSummary && view === 'Cards' && <div className="excel-payslip-email-tabs">
      <Segmented aria-label="Payslip email status" value={mailTab} disabled={busy} options={(['All', 'Pending', 'Missing', 'Queued', 'Sent', 'Attention'] as MailTab[]).map(value => ({ value, label: `${mailLabels[value]} (${tabCounts[value]})` }))} onChange={value => { setMailTab(value as MailTab); setSelectedIds([]) }} />
    </div>}
    {!!rows.length && emailStatus.error && <Alert type="error" showIcon message="Email status could not be verified" description={emailStatus.error} action={<Button onClick={emailStatus.refresh}>Retry status</Button>} />}
    {clientsLoading || loading ? <div className="excel-payslip-empty"><Spin tip="Loading Excel payslips..." /></div> : !rows.length ? <div className="excel-payslip-empty"><Empty description={clients.length ? clientId ? 'Choose salary month and location, then open a saved batch, or import a spreadsheet.' : 'Select a client before importing or opening saved batches.' : 'No authorized clients are available.'} /></div> : showingEmployeeSummary && batch ? <ExcelPayslipEmployeeSummary key={`employee-summary:${clientId}:${batch.id}`} batch={batch} busy={busy} view={view} onReviewSource={setReview} /> : <DataTable key={`payslips:${clientId}:${batch?.id}`} fillHeight rows={visibleRows} view={view} exportToolbar={<Space wrap size={4} className="excel-payslip-table-tools">
      {view === 'Table' && <Select aria-label="Table email status" value={tableMailTab} disabled={busy} style={{ width: 210 }} options={(['All', 'Pending', 'Missing', 'Queued', 'Sent', 'Attention'] as MailTab[]).map(value => ({ value, label: `${mailLabels[value]} (${tabCounts[value]})` }))} onChange={value => { setTableMailTab(value); setSelectedIds([]) }} />}
      <Button size="small" aria-label="Refresh email status" title="Refresh email status" icon={<ReloadOutlined />} loading={emailStatus.loading} disabled={busy} onClick={emailStatus.refresh} />
      <Button size="small" aria-label="Refresh Employee Master details" title="Refresh linked profile, contact, bank and salary details from Employee Master" icon={<ReloadOutlined />} loading={masterRefreshing} disabled={busy || loading} onClick={() => void refreshMasterDetails(true)}>Master details</Button>
      <Button size="small" disabled={busy || !visibleRows.length} onClick={() => setSelectedIds(visibleRows.map(row => row.id))}>Select all {visibleRows.length}</Button>
      <Button size="small" disabled={busy || !emailStatus.ready} onClick={() => { setNextEmailMode('Individual'); setSelectedIds(visibleRows.filter(row => emailValid(row.email.trim()) && canEmailRow(row.id)).map(row => row.id)) }}>Select with email</Button>
      <Button size="small" disabled={busy || !emailStatus.ready} onClick={() => { setNextEmailMode('Combined'); setSelectedIds(visibleRows.filter(row => !emailValid(row.email.trim()) && !row.employment?.blockedForMonth).map(row => row.id)) }}>Select missing email</Button>
      <Button size="small" disabled={busy} onClick={() => { setNextEmailMode('Individual'); setSelectedIds((validSelection.length ? validSelection : visibleRows.map(row => row.id)).filter(id => emailValid(rows.find(row => row.id === id)?.email || '') && canEmailRow(id))) }}>Exclude missing email</Button>
      {!!validSelection.length && <Button size="small" disabled={busy} onClick={() => setSelectedIds([])}>Clear selection ({validSelection.length})</Button>}
      {view === 'Table' && batch?.clientId === clientId && <ExcelPayslipSourceCodeSelection key={JSON.stringify([clientId, batch.id, batch.month, activeMailTab])} scope={{ clientId, batchId: batch.id, month: batch.month }} rows={rows} visibleRowIds={visibleRows.map(row => row.id)} disabled={busy} onSelect={setSelectedIds} />}
    </Space>} getRowId={row => row.id} rowClassName={row => row.employment?.lastWorkingDate ? 'employee-exit-record' : ''} exportFileName={`excel-payslips-${batch?.month}`} rowSelection={{ selectedRowKeys: validSelection, onChange: keys => setSelectedIds(keys.map(String)), getCheckboxProps: () => ({ disabled: busy }) }} columns={[
      { key: 'sourceRow', cardHidden: true, label: 'Source row', width: 105 }, { key: 'employeeName', label: 'Employee', width: 200 },
      { key: 'designation', label: 'Designation', width: 180, value: payslipDesignation },
      { key: 'calendarMonthDays', label: 'Month days (calendar)', width: 155, value: () => monthDays ?? 'Unavailable' },
      { key: 'presentDays', label: 'Present days', width: 145, value: row => attendanceDayText(rowAttendance(row).present), render: row => <ExcelPayslipAttendanceValue value={rowAttendance(row).present} /> },
      { key: 'payableDays', label: 'Payable days', width: 145, value: row => attendanceDayText(rowAttendance(row).payable), render: row => <ExcelPayslipAttendanceValue value={rowAttendance(row).payable} /> },
      ...(hasOtherSourceDays ? [{ key: 'sourceAttendanceDays', label: 'Other source days', width: 200, wrap: true, value: (row: ExcelPayslipRow) => sourceDayText(rowAttendance(row).source), render: (row: ExcelPayslipRow) => <ExcelPayslipAttendanceValue value={rowAttendance(row).source} showLabel /> }] : []),
      { key: 'employment', label: 'Employment', width: 185, value: row => row.employment?.identityReviewRequired ? 'Identity review required' : row.employment ? `${row.employment.status}${row.employment.lastWorkingDate ? ` · Last day ${row.employment.lastWorkingDate}` : ''}` : 'Not linked to Employee Master', render: row => <Space direction="vertical" size={2}><Tag color={row.employment?.lastWorkingDate ? 'red' : row.employment?.identityReviewRequired ? 'orange' : 'default'}>{row.employment?.identityReviewRequired ? 'Identity review' : row.employment?.status || 'Not linked'}</Tag>{row.employment?.lastWorkingDate && <span>Last day {row.employment.lastWorkingDate}</span>}</Space> },
      { key: 'emailStatus', label: 'Employee email status', width: 235, value: row => { const item = emailStatus.statuses.get(row.id); return item ? `${mailLabels[item.status]} ${item.email}`.trim() : 'Checking' }, render: row => {
        const item = emailStatus.statuses.get(row.id), timestamp = item?.sentAtUtc || item?.queuedAtUtc
        return item ? <Tooltip title={[item.message, timestamp ? new Date(timestamp).toLocaleString() : ''].filter(Boolean).join(' - ')}><div className="excel-payslip-email-status"><Tag color={item.status === 'Sent' && item.sentCopyStatus !== 'Saved' ? 'warning' : mailColors[item.status]}>{item.status === 'Sent' ? 'SMTP accepted' : item.status === 'Pending' && !emailValid(row.email) ? 'Email missing' : mailLabels[item.status]}</Tag>{item.email && item.status !== 'Pending' && <span className="excel-payslip-muted">To: {item.email}</span>}{['Sent', 'Delivered'].includes(item.status) && <Tag color={item.sentCopyStatus === 'Saved' ? 'green' : 'orange'}>{payslipSentCopyLabel(item.sentCopyStatus)}</Tag>}</div></Tooltip> : <span className="excel-payslip-muted">{emailStatus.error ? 'Unavailable' : 'Checking...'}</span>
      } },
      { key: 'coordinatorCopy', label: 'Coordinator copy', width: 245, value: row => (emailStatus.statuses.get(row.id)?.recipientDeliveries || []).filter(item => item.mode === 'Combined').map(item => `${item.email}: ${item.status}`).join('; '), render: row => <Space direction="vertical" size={2}>{(emailStatus.statuses.get(row.id)?.recipientDeliveries || []).filter(item => item.mode === 'Combined').map((item, i) => <Tooltip key={i} title={item.message}><div><Tag color={['Failed', 'Bounced'].includes(item.status) ? 'red' : 'blue'}>Coordinator copy: {item.status === 'Sent' ? 'SMTP accepted' : item.status}</Tag><div className="excel-payslip-muted">To: {item.email}</div>{['Sent', 'Delivered'].includes(item.status) && <Tag color={item.sentCopyStatus === 'Saved' ? 'green' : 'orange'}>{payslipSentCopyLabel(item.sentCopyStatus)}</Tag>}</div></Tooltip>)}</Space> },
      { key: 'deliveryReason', cardHidden: true, label: 'Delivery details', width: 320, wrap: true, value: row => emailStatus.statuses.get(row.id)?.message || '', render: row => <Tooltip title={emailStatus.statuses.get(row.id)?.message}><span className="excel-payslip-delivery-reason">{emailStatus.statuses.get(row.id)?.message || '-'}</span></Tooltip> },
      { key: 'employeeCode', label: 'Employee code' },
      { key: 'earnings', label: 'Earnings', value: row => sum(row.earnings), render: row => amount(sum(row.earnings)) }, { key: 'deductions', label: 'Deductions', value: row => sum(row.deductions), render: row => amount(sum(row.deductions)) }, { key: 'netPay', label: batch?.simpleLayout ? 'In Hand Salary' : 'Net pay as stated', render: row => amount(row.netPay) },
      { key: 'warnings', cardHidden: true, label: 'Review', value: row => row.warnings.join('; ') || 'No warnings', render: row => row.warnings.length ? <Button type="text" className="excel-payslip-warning-count" aria-label={`Review warnings for ${row.employeeName}`} onClick={() => setReview(row)} disabled={busy}><Tag color="orange">{row.warnings.length} warnings</Tag></Button> : <Tag color="green">No warnings</Tag> },
      { key: 'email', cardHidden: true, label: 'Email', render: row => row.email || <span className="excel-payslip-muted">Optional · add when sending</span> },
      { key: 'phone', cardHidden: true, label: 'Phone', width: 155, value: payslipPhoneValue },

    ]} onExcelExport={exportRows => {
      if (!batch) return
      const selected = validSelection.length ? exportRows.filter(row => validSelection.includes(row.id)) : exportRows
      if (!selected.length) { setError('No selected rows match the current table filters. Clear selection or filters and export again.'); return }
      if(selected.some(row=>row.masterDetails?.salary?.status==='Review required')){setError('Resolve current Master salary review before exporting these rows.');return}
      const report = payslipEmailExport(batch, selected)
      report[0].push('Month days (calendar)', 'Present days (source)', 'Payable days (source)', 'Other source days', 'Employment', 'Employee email status', 'Coordinator copy', 'Delivery details', 'Review', 'Designation','Annual CTC (Master)','Master sync')
      selected.forEach((row, index) => { const status = emailStatus.statuses.get(row.id), days = rowAttendance(row); report[index + 1].push(String(monthDays ?? 'Unavailable'), String(attendanceDayText(days.present)), String(attendanceDayText(days.payable)), sourceDayText(days.source), row.employment?.status || 'Not linked',
        status ? `${mailLabels[status.status]} ${status.email}`.trim() : 'Checking', (status?.recipientDeliveries || []).filter(item => item.mode === 'Combined').map(item => `${item.email}: ${item.status}`).join('; '),
        status?.message || '', row.warnings.join('; ') || 'No warnings', payslipDesignation(row),row.masterDetails?.linked?String(row.masterDetails.annualCtc??''):'',row.masterDetails?.linked?(row.masterDetails.salary?.status||'Current Master; source salary unchanged'):'Not configured') })
      downloadXlsx(`excel-payslips-${batch.month}.xlsx`, [{ name: 'Records', rows: report }])
    }} actionsWidth={compactActions ? 88 : 320} actions={row => compactActions ? <Dropdown menu={{ items: [
      { key: 'details', label: 'Details', disabled: busy, onClick: () => setReview(row) },
      { key: 'preview', label: 'Preview', disabled: busy || row.employment?.blockedForMonth, onClick: () => beginAction('preview', [row.id]) },
      { key: 'download', label: 'Download PDF', disabled: busy || row.employment?.blockedForMonth, onClick: () => beginAction('download', [row.id]) },
      ...(canManage ? [{ key: 'email', label: 'Email', disabled: busy || !canEmailRow(row.id), onClick: () => beginAction('send', [row.id]) }] : [])
    ] }}><Button size="small" aria-label={`Actions for ${row.employeeName}`}>Actions <DownOutlined /></Button></Dropdown> : <Space wrap size={4}><Button size="small" disabled={busy} onClick={() => setReview(row)}>Details</Button><Button size="small" disabled={busy || row.employment?.blockedForMonth} onClick={() => beginAction('preview', [row.id])}>Preview</Button><Button size="small" disabled={busy || row.employment?.blockedForMonth} onClick={() => beginAction('download', [row.id])}>Download PDF</Button>{canManage && <Button size="small" disabled={busy || !canEmailRow(row.id)} onClick={() => beginAction('send', [row.id])}>Email</Button>}</Space>} />}

    <ExcelPayslipOverview open={overviewOpen} permittedClients={clients} canConfigure={canConfigurePayroll} onClose={() => setOverviewOpen(false)} onOpen={(targetClient, targetBatch, setup) => {
      setOverviewOpen(false)
      if (targetClient === clientId) { void openHistoryBatch(targetBatch, false, setup && canConfigurePayroll); return }
      const next = new URLSearchParams(searchParams); next.set('clientId', String(targetClient)); next.set('batchId', targetBatch); next.delete('mailJobId')
      if (setup && canConfigurePayroll) next.set('reviewSetup', '1'); else next.delete('reviewSetup')
      setSearchParams(next)
    }} />
    <Drawer title={editingBatchId ? 'Edit payslip mapping' : 'Import Excel payslips'} open={importOpen} width="min(1120px, 98vw)" onClose={() => { if (!busy) setImportOpen(false) }} closable={!busy} maskClosable={!busy} className="excel-payslip-import" footer={<Space wrap className="excel-payslip-footer">
      <Button disabled={busy} onClick={() => setImportOpen(false)}>Cancel</Button>
      <Button type="primary" loading={busy} disabled={busy || !canManage || !signature || !imported.rows.length || !!imported.issues.length || mappingBusy || !templatesReady} onClick={() => void saveBatch()}>{locationFileQueue.length ? 'Save & next location' : 'Save changes'}</Button>
    </Space>}>
      <ExcelPayslipCodePreview clientId={clientId} codes={payslipPreviewCodes(sheet, headerRow, columns)} identityRows={session?.user.permissions.some(permission => ["employees.view", "employees.manage", "security.manage"].includes(permission)) || !!session?.user.clientId && session?.user.permissions.includes("client.users.manage") ? payslipPreviewIdentities(sheet, headerRow, columns) : undefined}><Form component="div" layout="vertical" disabled={busy}>
        {busy&&importOptions.saveStage&&<div className="excel-payslip-save-progress" role="status" aria-live="polite"><Spin size="small"/><span>{importOptions.saveStage}</span></div>}
        {editingBatchId ? <Alert type="info" showIcon message={`Editing ${month} · ${fileName}`} description="Save changes updates these payslips and remembers the mapping for future imports with the same headings. Other batches are retained." /> : <FileDropZone accept=".xlsx,.csv" title="Upload salary spreadsheets" hint="Location files save as separate batches. Save changes also remembers your mapping for the next import." fileName={fileName} onFile={file => { if (!busy) { setLocationFileQueue([]); void upload(file) } }} onFiles={files => { if (!busy) void uploadFiles(files) }} />}
        {!editingBatchId && <Form.Item label="Location / payroll unit" extra={`${locationFileQueue.length ? `${locationFileQueue.length} more location files queued. ` : ''}This label identifies the batch; salary formulas and employee locations are retained.`}><Input aria-label="Payslip batch location" maxLength={190} value={importLocationLabel} onChange={event => setImportLocationLabel(event.target.value)} /></Form.Item>}
        {!editingBatchId && <Checkbox checked={separateLocationFiles} disabled={busy || locationFileQueue.length > 0} onChange={event => setSeparateLocationFiles(event.target.checked)}>Keep location files as separate batches (turn off to combine and review source splits)</Checkbox>}
        {templatesLoading && <Spin tip="Loading salary templates..." />}
        {templatesError && <Alert type="error" showIcon message={templatesError} action={<Button onClick={() => setTemplatesReload(value => value + 1)}>Retry templates</Button>} />}
        {importError && <Alert type="error" showIcon message={importError} />}{mappingNotice && <Alert type={mappingNotice.startsWith('Saved mapping is temporarily unavailable.') ? 'warning' : 'success'} showIcon message={mappingNotice} />}
        {!!workbookTemplate?.warnings.length && <Alert type="warning" showIcon message="Template review" description={templateWarningSummary(workbookTemplate.warnings)} />}
        {!sheet && <Form.Item label="Salary month" required extra="Choose the payroll month before uploading multiple location workbooks."><Input aria-label="Payslip salary month" type="month" value={month} onChange={event => setMonth(event.target.value)} /></Form.Item>}
        {!!sourceParts.length && !editingBatchId && <Form.Item extra="Review the source payroll units before enabling this. Matching identity, different source workbooks and split attendance within the month are required; the original work location is preserved."><Checkbox checked={reviewSourceSplits} onChange={event => reviewSplitSources(event.target.checked)}>Allow verified transfers between source payroll units</Checkbox></Form.Item>}
        {sheet && <><Descriptions size="small" column={{ xs: 1, sm: 2, lg: 4 }} className="excel-payslip-import-destinations" aria-label="Excel data destinations"><Descriptions.Item label="Payslips">Saved amounts → PDF download</Descriptions.Item><Descriptions.Item label="Salary setup">Monthly inputs + formulas → components and templates</Descriptions.Item><Descriptions.Item label="Attendance">Reviewed days → this employee and salary month</Descriptions.Item><Descriptions.Item label="Employee Master">Employee details → matched or reviewed new records</Descriptions.Item></Descriptions><div className="excel-payslip-form-grid"><Form.Item label="Worksheet"><Select aria-label="Payslip worksheet" disabled={!!editingBatchId} value={sheetName} options={sheets.map(item => ({ value: item.name, label: item.name }))} onChange={value => { const next = sheets.find(item => item.name === value)!; setSheetName(value); setMonth(next.template?.month || inferPayslipMonth(next)); setSimpleLayout(next.template?.simpleLayout === true) }} /></Form.Item><Form.Item label="Header row"><InputNumber aria-label="Payslip header row" disabled={!!editingBatchId} min={1} max={100000} value={headerRow} onChange={value => setHeaderRow(value || 1)} /></Form.Item><Form.Item label="Salary month" required><Input aria-label="Payslip salary month" disabled={!!editingBatchId} type="month" value={month} onChange={event => setMonth(event.target.value)} /></Form.Item></div>
          {dependencyReport && <ExcelWorkbookDependencies books={dependencyBooks} mappings={dependencyMappings} report={dependencyReport} disabled={busy || mappingBusy} reviewedKey={reviewedCaptureKey} referenceOnly={referenceOnly} onFiles={files => void supplyDependencyFiles(files)} onMappings={value => { setDependencyMappings(value); setReviewedCaptureKey(''); setReferenceOnly(false) }} onReview={setReviewedCaptureKey} onReferenceOnly={setReferenceOnly} />}
          <details className="excel-payslip-import-options"><summary>More import options{template && <Tag color="blue">Existing template: {template.name}</Tag>}</summary>
            <Form.Item label="Fill missing work location (optional)" extra="Enter the confirmed location for this file. Fills only literal blanks on included employee rows; existing locations, salary amounts and Employee Master stay unchanged. Review and save this batch to keep the change.">
              <Space.Compact block><Input aria-label="Missing payslip work location" maxLength={190} value={missingWorkLocation} onChange={event => setMissingWorkLocation(event.target.value)} placeholder="Confirmed work location" /><Button disabled={!canManage || busy || mappingBusy || !missingWorkLocation.trim() || workLocationColumns(columns).length !== 1} onClick={() => {
                try {
                  const result = fillMissingPayslipLocations(sheet, columns, imported.rows.map(row => row.sourceRow), missingWorkLocation)
                  setSheets(current => current.map(item => item === sheet ? result.sheet : item))
                  setMappingNotice(`${result.changed} blank work locations filled in this preview. Review and ${editingBatchId ? 'update the selected batch' : 'save the location batch'} to keep them.`)
                } catch (failure) { setImportError(failure instanceof Error ? failure.message : 'Unable to fill work locations.') }
              }}>Fill blank locations</Button></Space.Compact>
              {workLocationColumns(columns).length !== 1 && <span className="excel-payslip-muted">Map one Work Location column as Information to use this option.</span>}
            </Form.Item>
            <Form.Item label="Existing salary template (optional)" extra="Keep Use uploaded Excel for this import. An existing template only helps match columns to existing components; selecting it does not assign a template to employees."><Select aria-label="Payslip salary template" loading={templatesLoading} disabled={!templatesReady || suggesting} value={templateId || ''} options={[{ value: '', label: 'Use uploaded Excel (recommended)' }, ...templates.map(item => ({ value: String(item.id), label: item.name }))]} onChange={value => { setTemplateId(value); setColumns(current => current.map(column => ({ ...column, componentId: undefined }))) }} /></Form.Item>
            <Form.Item extra="Changes the downloaded PDF layout only; salary calculations stay the same."><Checkbox checked={importOptions.simpleLayout} onChange={event => setSimpleLayout(current => ({ ...(typeof current === 'boolean' ? { simpleLayout: current } : current), simpleLayout: event.target.checked }))}>Compact payslip PDF</Checkbox></Form.Item>
          </details>
          <Alert type="info" showIcon message="Common headings are mapped automatically. Use suggested mapping to review roles and handle empty component amounts." description="Use suggested mapping treats literal blanks in earnings, deductions and employer contributions as zero. Existing formulas and amounts stay unchanged. Missing formula results, Excel errors and blank net/control totals still require review. You can change the Blank amounts checkbox for any column. Blank employee codes are assigned on Save batch; serial numbers are not employee codes." action={<Button size="small" loading={suggesting} disabled={profileLoading || busy || !canManage} onClick={() => void suggestMapping()}>Use suggested mapping</Button>} />
          <ExcelPayslipEmployeeCodes clientId={clientId} blankCount={imported.rows.filter(row => !row.employeeCode.trim()).length} providedCodes={imported.rows.map(row => row.employeeCode)} value={importOptions.employeeCodeGeneration} disabled={busy || mappingBusy || !canManage} onChange={value => setSimpleLayout(current => ({ ...(typeof current === 'boolean' ? { simpleLayout: current } : current), employeeCodeGeneration: value }))} />
          <ExcelPayslipMappingPreview sheet={sheet} headerRow={headerRow} columns={columns} fileName={fileName} excludedRows={imported.excludedRows} template={template} disabled={busy || mappingBusy || !canManage} onPatch={patchColumn} onSuggest={() => void suggestMapping()} onExclude={sourceRow => setExcludedRows(current => [...new Set([...current, sourceRow])])} onInclude={sourceRow => setExcludedRows(current => current.filter(row => row !== sourceRow))} />
          <div className="excel-payslip-mapping"><DataTable rows={columns} loading={mappingBusy} title="Column mapping" getRowId={column => column.columnIndex} hideSearch exportDisabled pageSizeOptions={[10, 25, 50]} columns={[
            { key: 'sourceHeader', label: 'Source column', width: 210, render: column => <><strong>{excelColumnLetter(column.columnIndex)}</strong> · {column.sourceHeader || '(blank heading)'} {mappingReview.includes(column.columnIndex) && <Tag color="orange">Review</Tag>}</> },
            { key: 'sample', label: 'First employee value', width: 170, value: column => formatPayslipSourceCell(sheet.rows.find(row => row.sourceRow > headerRow && row.cells.some(cell => cell?.value))?.cells[column.columnIndex], column.sourceHeader) },
            { key: 'componentId', label: 'Template component', width: 240, filterable: false, sortable: false, render: column => <Select aria-label={`Column ${excelColumnLetter(column.columnIndex)} template component`} value={column.componentId || ''} disabled={!template || mappingBusy} showSearch optionFilterProp="label" options={[{ value: '', label: 'Manual / not mapped' }, ...(template?.components || []).map(component => ({ value: String(component.id), label: `${component.code} · ${component.name} (${component.category})` }))]} onChange={value => { const component = template?.components.find(item => String(item.id) === value); patchColumn(column.columnIndex, component ? { componentId: value, label: component.name, kind: categoryKind(component.category) } : { componentId: undefined }) }} style={{ width: '100%' }} /> },
            { key: 'kind', label: 'Use as', width: 205, filterable: false, sortable: false, render: column => <Select aria-label={`Column ${excelColumnLetter(column.columnIndex)} use as`} value={column.kind} disabled={mappingBusy} options={payslipColumnKinds} onChange={kind => patchColumn(column.columnIndex, { kind, componentId: undefined, blankAsZero: isPayslipAmountKind(kind) ? column.blankAsZero : undefined })} style={{ width: '100%' }} /> },
            { key: 'label', label: 'Payslip label', width: 205, filterable: false, sortable: false, render: column => <Input aria-label={`Column ${excelColumnLetter(column.columnIndex)} label`} value={column.label} maxLength={80} disabled={mappingBusy} onChange={event => patchColumn(column.columnIndex, { label: event.target.value })} /> },
            { key: 'blankAsZero', label: 'Blank amounts', width: 220, filterable: false, sortable: false, render: column => <Checkbox aria-label={`Column ${excelColumnLetter(column.columnIndex)} blanks as zero`} checked={column.blankAsZero === true} disabled={mappingBusy || !isPayslipAmountKind(column.kind)} onChange={event => patchColumn(column.columnIndex, { blankAsZero: event.target.checked })}>Treat blanks as zero</Checkbox> },
          ]} /></div>
          <Divider />
          <Space wrap><Tag color="blue">{imported.rows.length} employee rows</Tag><Tag>{imported.excludedRows.length} blank-name / total / excluded rows</Tag><Tag color={imported.issues.length ? 'red' : 'green'}>{imported.issues.length} cell / mapping issues</Tag></Space>
          {!!imported.excludedRows.length && <p className="excel-payslip-muted">Excluded source rows: {imported.excludedRows.slice(0, 30).join(', ')}{imported.excludedRows.length > 30 ? '…' : ''}. Empty formatting rows are omitted.</p>}
          {!!imported.excludedDetails.length && <DataTable rows={imported.excludedDetails} title="Excluded row review" getRowId={row => row.sourceRow} exportDisabled columns={[{ key: 'sourceRow', label: 'Source row', width: 100 }, { key: 'reason', label: 'Reason', wrap: true }, { key: 'amounts', label: 'Saved values in mapped amount columns', wrap: true }]} />}
          {imported.issues.length > 0 && <DataTable rows={imported.issues} title="Resolve before saving" getRowId={(item, index) => `${item.sourceRow}:${item.column}:${index}`} exportDisabled columns={[{ key: 'sourceRow', label: 'Source row' }, { key: 'column', label: 'Column' }, { key: 'message', label: 'Issue', wrap: true }]} actions={issue => issue.sourceRow > headerRow && sheet.rows.some(row => row.sourceRow === issue.sourceRow && row.cells[columns.find(c => c.kind === 'employeeName')?.columnIndex ?? -1]?.value.trim()) ? <Tooltip title="Keep the original source row for review and prepare the other employees."><Button size="small" danger onClick={() => setExcludedRows(current => [...new Set([...current, issue.sourceRow])])}>Keep row pending</Button></Tooltip> : null} />}
          <ExcelPayslipEmployeePreview rows={imported.rows} simpleLayout={importOptions.simpleLayout} generationEnabled={importOptions.employeeCodeGeneration?.enabled !== false} disabled={busy || mappingBusy} canManage={canManage} amount={amount} onDetails={setReview} onCorrect={row => correctRow(row)} onExclude={sourceRow => setExcludedRows(current => [...new Set([...current, sourceRow])])} />
          {!!excludedRows.length && <Button onClick={() => setExcludedRows([])}>Restore manually excluded rows</Button>}
        </>}
      </Form></ExcelPayslipCodePreview>
    </Drawer>

    <Drawer title={<Space wrap><span>Saved Excel payslips</span><Tag color="blue" className="excel-payslip-history-client" aria-label="Saved payslips client">{clientName || 'Select client'}</Tag></Space>} className="excel-payslip-history" open={historyOpen} width="min(1040px, 96vw)" onClose={() => { if (!busy) setHistoryOpen(false) }}>
      <div className="excel-payslip-history-controls">{savedScopeControls(true)}</div>
      <DataTable key={`saved:${clientId}:${savedScope.month}:${savedScope.location}`} fillHeight rows={savedScope.rows} loading={historyLoading} getRowId={row => row.id} title={savedScope.month ? `Saved batches — ${savedPayslipMonthLabel(savedScope.month)}` : 'Saved batches'} rowLabel="batches" emptyText="No saved batches for this client, salary month and location." rowClassName={row => latestByMonth.get(row.month) === row.id ? 'excel-payslip-latest' : ''} columns={[
        { key: 'month', label: 'Salary month', render: row => savedPayslipMonthLabel(row.month) },
        { key: 'locationLabel', label: 'Location / payroll unit', value: row => row.locationLabel || 'Existing batch' },
        { key: 'sourceFileName', label: 'Source file' }, { key: 'sheetName', label: 'Worksheet' }, { key: 'rowCount', label: 'Payslips' }, { key: 'createdAtUtc', label: 'Saved at', value: row => new Date(row.createdAtUtc).toLocaleString() }, { key: 'createdBy', label: 'Saved by' },
      ]} actionsWidth={170} actions={row => row.isConsolidatedSource ? <Space direction="vertical" size={4}><Button size="small" disabled={busy} onClick={() => setRetainedSourceId(row.id)}>View retained source</Button>{row.canonicalBatchId && <Button size="small" disabled={busy} onClick={() => void openHistoryBatch(row.canonicalBatchId!)}>Open working batch</Button>}</Space> : <Space direction="vertical" size={4}>
        {row.id === batch?.id && <Tag color="blue">Viewing</Tag>}<Button size="small" disabled={busy} onClick={() => void openHistoryBatch(row.id)}>Open batch</Button>
        {canConfigurePayroll && <Button size="small" disabled={busy} onClick={() => void openHistoryBatch(row.id, false, true)}>Master setup</Button>}
        {canManage && <Button size="small" disabled={busy} onClick={() => void editMapping(row.id)}>Edit mapping</Button>}
        {canManage && <ExcelPayslipBatchLifecycle key={`${clientId}:${row.id}`} clientId={clientId} batchId={row.id} canDelete={session?.user.permissions.includes('settings.manage') === true} disabled={busy} onInspectBatch={id => { void openHistoryBatch(id) }} onDeleted={() => { void handleBatchDeleted(row.id) }} />}
      </Space>} />
    </Drawer>
    <ExcelPayslipConsolidation key={`consolidation:${clientId}`} open={consolidationOpen} clientId={clientId} batches={history} onClose={() => setConsolidationOpen(false)} onChanged={id => { void consolidationChanged(id) }} />
    {retainedSourceId && <ExcelPayslipRetainedSource key={`${clientId}:${retainedSourceId}`} clientId={clientId} batchId={retainedSourceId} onClose={() => setRetainedSourceId('')} />}
    <Drawer title={review ? `${review.employeeName} · Source row ${review.sourceRow}` : 'Payslip details'} open={!!review} width={importOpen ? 'min(1040px, 96vw)' : 'min(720px, 96vw)'} className="excel-payslip-row-review" onClose={() => { if (!busy) setReview(null) }} closable={!busy} footer={<Space wrap className="excel-payslip-footer"><Button disabled={busy} onClick={() => setReview(null)}>Close</Button>{canManage && review && <Button type="primary" disabled={busy || mappingBusy} onClick={() => correctRow(review)}>Correct amounts</Button>}</Space>}>{review && <><ExcelPayslipRowDetails clientId={clientId} row={review} importOpen={importOpen} compareMaster={session?.user.permissions.some(permission => ['employees.view', 'employees.manage', 'security.manage'].includes(permission)) === true || !!session?.user.clientId && session?.user.permissions.includes('client.users.manage') === true} deliveryDetails={emailStatus.statuses.get(review.id)?.message || 'Not yet checked'} /><PayslipReconciliation row={review} />{[['Earnings', review.earnings], ['Deductions', review.deductions], ['Employer contributions', review.employerContributions]].map(([label, items]) => <div key={String(label)}><Divider orientation="left">{String(label)}</Divider>{(items as { label: string; amount: number }[]).map((item, index) => <p className="excel-payslip-amount" key={index}><span>{item.label}</span><strong>{amount(item.amount)}</strong></p>)}</div>)}<Divider /><p className="excel-payslip-amount"><strong>{(importOpen ? importOptions.simpleLayout : batch?.simpleLayout) ? 'In Hand Salary' : 'Net pay as stated'}</strong><strong>{amount(review.netPay)}</strong></p>{review.warnings.map((warning, index) => <Alert key={index} type="warning" showIcon message={warning} />)}</>}</Drawer>

    {correction?.clientId === clientId && correction.sourceRows && <ExcelPayslipBulkAmountEditor key={`bulk:${clientId}:${editingBatchId}`} sheet={correction.sheet} columns={correction.columns} sourceRows={correction.sourceRows} busy={busy} ready={templatesReady && !mappingBusy} error={importError} onClose={() => setCorrection(null)} onSave={(edits, calculated) => { if (!canManage || busy || !templatesReady || mappingBusy) return; try { if (calculated) { void saveBatch(calculated); return } const changed = correctPayslipBatchAmounts(correction.sheet, correction.columns, edits); if (changed.changed) void saveBatch(changed.sheet) } catch (failure) { setImportError(failure instanceof Error ? failure.message : 'Unable to save corrections.') } }} />}
    {correction?.clientId === clientId && !correction.sourceRows && <ExcelPayslipAmountEditor key={`${clientId}:${editingBatchId}:${correction.sourceRow}`} sheet={correction.sheet} columns={correction.columns} sourceRow={correction.sourceRow} busy={busy} ready={templatesReady && !mappingBusy} error={importError} onClose={() => setCorrection(null)} onSave={(edits, calculated) => { void saveCorrection(edits, calculated) }} />}

    <Drawer title={resendingCorrected ? 'Resend corrected payslips' : emailing ? 'Email imported payslips' : 'Payslip PDF'} open={!!action} width={resendingCorrected ? 960 : 'min(960px, 98vw)'} rootClassName={resendingCorrected ? 'excel-payslip-corrected-resend-root' : undefined} contentWrapperStyle={resendingCorrected ? { width: 'min(960px, 100vw)', maxWidth: '100vw' } : undefined} style={resendingCorrected ? { width: '100%', maxWidth: '100%', minWidth: 0 } : undefined} onClose={() => { if (!busy) { setAction(null); setPdfUrl('') } }} closable={!busy} maskClosable={!busy} className="excel-payslip-action" footer={<Space wrap className="excel-payslip-footer"><Button disabled={busy} onClick={() => { setAction(null); setPdfUrl('') }}>Close</Button>{pdfUrl && <><Button onClick={() => iframe.current?.contentWindow?.print()}>Print PDF</Button><Button href={pdfUrl} download={`payslips-${batch?.month}.pdf`}>Download PDF</Button></>}{emailing ? <Button type="primary" loading={busy} disabled={!canManage || resendingCorrected && (!supportsCorrectedResend || !acknowledgeResend && !pendingSendIds.length) || sendMode === 'Combined' && !emailValid(combinedEmail.trim()) || (requestingEmailIds ? !emailRequestRows.length || needsAck : needsAck) || (!pendingSendIds.length && !selectedMailRows.some(row => canEmailRow(row.id, sendMode, combinedEmail) && !delivery.some(item => item.rowId === row.id && item.status !== 'Error')))} onClick={() => void send()}>{sendProgress || (requestingEmailIds ? attachRequestPayslips ? 'Request IDs & send combined PDF' : 'Request email IDs' : pendingSendIds.length ? 'Retry / check email request' : resendingCorrected ? 'Resend corrected payslips' : delivery.length ? 'Send remaining emails' : 'Send email')}</Button> : <Button type="primary" loading={busy} disabled={needsAck || !actionRows.length} onClick={() => void createPdf()}>{action?.kind === 'download' ? 'Generate & download PDF' : 'Generate preview'}</Button>}</Space>}>
      <Space wrap><Tag>{actionRows.length} payslips</Tag><Tag>{batch?.month}</Tag></Space>
      {resendingCorrected && <><Descriptions size="small" column={compactActions ? 1 : 2}><Descriptions.Item label="Client">{clientName}</Descriptions.Item><Descriptions.Item label="Salary month">{batch?.month}</Descriptions.Item><Descriptions.Item label="Selected recipients">{resendReviewRows.length}</Descriptions.Item><Descriptions.Item label="Saved batch">{batch?.sourceFileName}</Descriptions.Item></Descriptions><Alert type="warning" showIcon message="These employees can receive another email for the same salary month." description="Corrected PDFs use current linked Employee Master profile, contact and bank details with the saved Excel salary amounts. Salary is not recalculated. Queued, delayed or uncertain deliveries must finish or be resolved first." /><Checkbox checked={acknowledgeResend} disabled={busy || pendingSendIds.length > 0 || !emailStatus.ready || !selectedMailRows.length} onChange={event => setAcknowledgeResend(event.target.checked)}>I confirm these {resendReviewRows.length} employees should receive corrected {batch?.month} payslips again.</Checkbox></>}
      <Form.Item label="Amount display" style={{ marginTop: 16 }}><Select aria-label="Payslip amount display" value={amountDecimalPlaces} disabled={busy || pendingSendIds.length > 0 || !!pendingEmailRequest.current} options={[{ value: 0, label: 'Whole rupees' }, { value: 2, label: '2 decimal places' }]} onChange={value => { setAmountDecimalPlaces(value); setPdfUrl(''); if (resendingCorrected) setAcknowledgeResend(false) }} style={{ width: 210 }} /></Form.Item>
      {actionError && <Alert type="error" showIcon message={actionError} />}
      {emailing && currentActionMailJob && <ExcelPayslipMailProgress jobs={[currentActionMailJob]} selectedId={currentActionMailJob.id} onSelect={chooseMailJob} loading={mailJobs.loading} error={mailJobs.error} onRefresh={mailJobs.refresh} />}
      {(!requestingEmailIds || attachRequestPayslips) && !!warningRows.length && <><Alert type="warning" showIcon message={`${warningRows.length} payslips have financial review warnings. The imported net pay remains unchanged.`} /><DataTable rows={warningRows} getRowId={row => row.id} exportDisabled columns={[{ key: 'sourceRow', label: 'Source row' }, { key: 'employeeName', label: 'Employee' }, { key: 'warnings', label: 'Warnings', value: row => row.warnings.join('; '), wrap: true }]} /><Checkbox checked={acknowledgeWarnings} disabled={busy} onChange={event => setAcknowledgeWarnings(event.target.checked)}>I reviewed these warnings and want to use the imported amounts.</Checkbox></>}
      {resendingCorrected && <>
        <Alert type="info" showIcon message="Individual corrected PDF to each selected employee" description="Choose employees below. Select filtered uses this list's search and column filters. After you confirm, progress continues here and in Notifications." />
        {emailStatus.error && <Alert type="error" showIcon message={emailStatus.error} action={<Button onClick={emailStatus.refresh}>Retry status</Button>} />}
        {missingEmailRows.length > 0 && <Alert type="warning" showIcon message={`${missingEmailRows.length} employees need a valid email before they can be selected.`} />}
        <Form component="div" layout="vertical" disabled={busy}>
          <Space wrap className="excel-corrected-recipient-controls" style={{ marginBottom: 12 }}>
            <Button disabled={busy || pendingSendIds.length > 0 || !emailStatus.ready} onClick={() => { setExcludedRecipientIds([]); setExcludeMissingRecipients(true); setAcknowledgeResend(false); setAcknowledgeWarnings(false) }}>Select all with email</Button>
            <Button disabled={busy || pendingSendIds.length > 0 || !emailStatus.ready || resendFilteredIds === null} onClick={() => { const visible = new Set(resendFilteredIds || []); setExcludedRecipientIds(actionRows.filter(row => !visible.has(row.id)).map(row => row.id)); setAcknowledgeResend(false); setAcknowledgeWarnings(false) }}>Select filtered with email</Button>
            <Button disabled={busy || pendingSendIds.length > 0} onClick={() => { setExcludedRecipientIds(actionRows.map(row => row.id)); setAcknowledgeResend(false); setAcknowledgeWarnings(false) }}>Clear recipient selection</Button>
            <Tag>{selectedMailRows.length} selected</Tag>
          </Space>
          <DataTable rows={actionRows} getRowId={row => row.id} title="Recipients for corrected resend" exportDisabled onVisibleRowsChange={captureResendFilteredRows}
            rowSelection={{ selectedRowKeys: selectedMailRows.map(row => row.id), onChange: keys => { setExcludedRecipientIds(actionRows.filter(row => !keys.includes(row.id)).map(row => row.id)); setAcknowledgeResend(false); setAcknowledgeWarnings(false) }, getCheckboxProps: row => ({ disabled: busy || pendingSendIds.length > 0 || !canEmailRow(row.id) }) }}
            columns={[
              { key: 'sourceRow', label: 'Source row' },
              { key: 'employeeCode', label: 'Employee code' },
              { key: 'employeeName', label: 'Employee' },
              { key: 'previousDelivery', label: 'Previous delivery', value: row => mailLabels[emailStatus.statuses.get(row.id)?.status || 'Unknown'] },
              { key: 'resendEligibility', label: 'Resend review', wrap: true, value: row => row.employment?.identityReviewRequired ? 'Review employee matching before resending.' : correctedPayslipResendBlockReason(emailStatus.statuses.get(row.id)) || (emailValid(row.email.trim()) ? 'Ready for corrected resend' : 'Valid employee email required') },
              { key: 'email', label: 'Recipient email', value: row => row.email || 'Missing employee email' },
            ]} />
        </Form>
        <p className="excel-payslip-muted">Recipients come from current linked Employee Master details or the saved source. Update an incorrect or missing employee email before resending. Saved salary amounts are unchanged.</p>
        {!!delivery.length && <DataTable rows={delivery} getRowId={(row, index) => `${row.rowId}:${index}`} title="Corrected email results" columns={[{ key: 'employeeName', label: 'Employee' }, { key: 'email', label: 'Recipient' }, { key: 'status', label: 'Status' }, { key: 'message', label: 'Details', wrap: true }]} />}
      </>}
      {action?.kind === 'send' && <><Alert type="info" showIcon message="Only unsent payslips are included. You can also request missing email IDs without sending their payslips." description={requestingEmailIds ? attachRequestPayslips ? 'The employee details and one combined salary PDF for employees missing email IDs will go to the recipient below. Personal employee email delivery remains unsent.' : 'The request contains employee codes, names and work locations. No salary PDF is attached, and payslips remain unsent.' : `After saving the email job, delivery continues in the background. Track progress here or in Notifications.${sendMode === 'Combined' ? ' Combined delivery sends ONE coordinator email. It does not send employee emails or mark them as sent.' : ''}`} />{emailStatus.error && <Alert type="error" showIcon message={emailStatus.error} action={<Button onClick={emailStatus.refresh}>Retry status</Button>} />}{sendMode === 'Individual' && missingEmailRows.length > 0 && <Alert type="warning" showIcon message={`${missingEmailRows.length} recipients need an email. Bulk sending queues valid recipients and reports missing or invalid emails per row.`} />}<Divider /><Form component="div" layout="vertical" disabled={busy}><Form.Item label="Email delivery"><Select aria-label="Payslip email delivery" disabled={pendingSendIds.length > 0 || !!pendingEmailRequest.current} value={sendMode} options={[{ value: 'Individual', label: 'Individual PDF to each employee' }, { value: 'Combined', label: 'Combined PDF to one email address' }]} onChange={value => { setSendMode(value); setActionMailJob(null); setActionError(''); setDelivery([]); setExcludedRecipientIds([]) }} /></Form.Item>{sendMode === 'Combined' ? <><Form.Item label="Recipient email" required><Input aria-label="Combined payslip recipient" disabled={pendingSendIds.length > 0 || !!pendingEmailRequest.current} type="email" value={combinedEmail} onChange={event => setCombinedEmail(event.target.value)} /></Form.Item>{!!emailRequestRows.length && <Checkbox checked={requestMissingEmails} disabled={pendingSendIds.length > 0 || !!pendingEmailRequest.current} onChange={event => setRequestMissingEmails(event.target.checked)}>Request missing email IDs</Checkbox>}{requestingEmailIds && <><p><Checkbox checked={attachRequestPayslips} disabled={pendingSendIds.length > 0 || !!pendingEmailRequest.current} onChange={event => { setAttachRequestPayslips(event.target.checked); setAcknowledgeWarnings(false) }}>Attach their salary slips as one combined PDF</Checkbox></p><DataTable rows={emailRequestRows} getRowId={row => row.id} exportDisabled title="Employees needing email IDs" columns={[{ key: 'employeeCode', label: 'Employee Code' }, { key: 'employeeName', label: 'Employee Name' }, { key: 'location', label: 'Work Location', value: row => row.information.find(item => /location|tehsil/i.test(item.label))?.value || '' }]} /></>}</> : <><Space wrap style={{ marginBottom: 12 }}><Checkbox checked={excludeMissingRecipients} disabled={busy || pendingSendIds.length > 0} onChange={event => setExcludeMissingRecipients(event.target.checked)}>Exclude missing / invalid email</Checkbox><Button disabled={busy || pendingSendIds.length > 0} onClick={() => { setExcludedRecipientIds([]); setExcludeMissingRecipients(true) }}>Select all with email</Button><Button disabled={busy || pendingSendIds.length > 0} onClick={() => setExcludedRecipientIds(actionRows.map(row => row.id))}>Clear recipient selection</Button><Tag>{selectedMailRows.length} selected; {missingEmailRows.length} email missing / invalid</Tag></Space><DataTable rows={actionRows} getRowId={row => row.id} title="Recipients for this send" exportDisabled rowSelection={{ selectedRowKeys: selectedMailRows.map(row => row.id), onChange: keys => setExcludedRecipientIds(actionRows.filter(row => !keys.includes(row.id)).map(row => row.id)), getCheckboxProps: row => ({ disabled: busy || pendingSendIds.length > 0 || !canEmailRow(row.id) || excludeMissingRecipients && !emailValid((emailOverrides[row.id] ?? row.email).trim()) }) }} columns={[{ key: 'sourceRow', label: 'Source row' }, { key: 'employeeName', label: 'Employee' }, { key: 'email', label: 'Email override', render: row => <Input aria-label={`Email for source row ${row.sourceRow}`} disabled={pendingSendIds.includes(row.id) || delivery.some(item => item.rowId === row.id && item.status !== 'Error')} value={emailOverrides[row.id] ?? row.email} placeholder="Email required only for sending" onChange={event => setEmailOverrides(current => ({ ...current, [row.id]: event.target.value }))} /> }]} /></>}</Form><p className="excel-payslip-muted">Email overrides apply to this send. They do not edit the saved batch or employee records.</p>{!!delivery.length && <DataTable rows={delivery} getRowId={(row, index) => `${row.rowId}:${index}`} title="Email results" columns={[{ key: 'employeeName', label: 'Employee' }, { key: 'email', label: 'Recipient' }, { key: 'status', label: 'Status' }, { key: 'message', label: 'Details', wrap: true }]} />}</>}
      {pdfUrl && <iframe ref={iframe} title="Imported payslip PDF preview" src={pdfUrl} className="excel-payslip-pdf" />}
    </Drawer>
  </section>
}
