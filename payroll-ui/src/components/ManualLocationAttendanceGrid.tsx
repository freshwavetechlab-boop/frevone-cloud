import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { Alert, Button, Drawer, Input, Select, Space } from 'antd'
import { ArrowLeftOutlined, CalendarOutlined, CheckOutlined, CheckSquareOutlined, CloseOutlined, DeleteOutlined, DownloadOutlined, EnvironmentOutlined, FilterOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, SwapOutlined, UploadOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import AttendanceCalendarGrid from './AttendanceCalendarGrid'
import { PageHeaderPortal } from './layout/AppPageHeader'
import AttendancePayrollNavigation, { type AttendancePayrollNavigate } from './AttendancePayrollNavigation'
import { getManualLocationAttendance, previewManualLocationAttendance, saveManualLocationAttendance, type ManualLocationContext, type ManualLocationRow, type ManualLocationReview } from '../services/manualLocationAttendanceService'
import { locationAttendanceKey, locationAttendancePolicyFor, locationAttendanceRows, locationAttendanceWorkbook, locationDayUnits, locationPolicyApplies, normalizeLocationDay, readLocationAttendanceWorkbook, reviewLocationAttendance, selectLocationAttendanceRows } from '../utils/manualLocationAttendance'
import { downloadXlsx } from '../utils/xlsx'
import { parseImportPreviewSheets } from '../utils/importPreview'
import { attendanceCellSelectionKey, planAttendancePaste, selectAttendanceCell } from '../utils/attendanceCellSelection'
import type { ToastType } from './ToastProvider'
import './ManualLocationAttendanceGrid.css'

type Props = { clientId: number; reviewMonth?: string; onReviewMonthChange?: (month: string) => void; employeeIds?: number[]; navigationLocationId?: number;
  clientControl?: ReactNode; headerControlsSlot?: string; onPayrollNavigate?: AttendancePayrollNavigate; onMessage: (message: string, type?: ToastType) => void; onBack: () => void; initialContext?: ManualLocationContext | null; viewControls?: ReactNode; onViewStateChange?: (state: { dirty: boolean; busy: boolean }) => void }
const statuses = [{ value: '', label: 'Pending' }, { value: 'P', label: '1' }, { value: 'A', label: '0' }, { value: 'HD', label: '0.5' }, { value: 'N/A', label: 'N/A' }]
const bulkScopes = [{ value: 'all', label: 'All visible dates' }, { value: 'cycle', label: 'Attendance cycle' }, { value: 'weekends', label: 'Sat + Sun' }, { value: 'saturday', label: 'Saturday' }, { value: 'sunday', label: 'Sunday' }, { value: 'date', label: 'Selected date' }]
type CalendarCell = { rowKey: string; date: string }
const signature = (rows: ManualLocationRow[]) => JSON.stringify(rows.map(row => ({ employeeId: row.employeeId, workLocationId: row.workLocationId, payrollDivisor: row.payrollDivisor,
  days: Object.entries(row.days).sort((a, b) => Number(a[0]) - Number(b[0])).map(([day, status]) => [day, normalizeLocationDay(status)]) })).sort((a, b) => a.workLocationId - b.workLocationId))

export default function ManualLocationAttendanceGrid(p: Props) {
  const [month, setMonth] = useState(p.reviewMonth || new Date().toISOString().slice(0, 7)), [context, setContext] = useState<ManualLocationContext | null>(null)
  const [rows, setRows] = useState<ManualLocationRow[]>([]), [saved, setSaved] = useState<ManualLocationRow[]>([]), [error, setError] = useState('')
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [uploading, setUploading] = useState(false), [revision, setRevision] = useState(0), [review, setReview] = useState(false)
  const [addEmployeeIds, setAddEmployeeIds] = useState<number[]>([]), [addSearch, setAddSearch] = useState(''), [addLocationId, setAddLocationId] = useState<number>(), [addOpen, setAddOpen] = useState(false)
  const [importMessage, setImportMessage] = useState('')
  const [fillKey, setFillKey] = useState(''), [from, setFrom] = useState(1), [to, setTo] = useState(1), [fill, setFill] = useState('P')
  const [locationId, setLocationId] = useState(p.navigationLocationId || 0)
  const [query, setQuery] = useState(''), [rowFilter, setRowFilter] = useState('')
  const [bulkScope, setBulkScope] = useState('all'), [bulkDate, setBulkDate] = useState('')
  const [gridEdit, setGridEdit] = useState<CalendarCell | null>(null), [selectedCells, setSelectedCells] = useState<Set<string>>(new Set())
  const [selectionMode, setSelectionMode] = useState<string | null>(null), [selectionAnchor, setSelectionAnchor] = useState<CalendarCell | null>(null)
  const [preview, setPreview] = useState<ManualLocationReview | null>(null), [previewLoading, setPreviewLoading] = useState(false)
  const [previewRetry, setPreviewRetry] = useState(0)
  const previewSequence = useRef(0)
  const sequence = useRef(0), busy = useRef(false), uploadBusy = useRef(false), uploadSequence = useRef(0), stateVersion = useRef(0)
  const employeeScope = JSON.stringify(p.employeeIds ? [...new Set(p.employeeIds)].sort((a, b) => a - b) : null)
  const scope = `${p.clientId}:${month}:${employeeScope}`, currentScope = useRef(scope); currentScope.current = scope
  const install = (next: ManualLocationContext) => { const nextRows = locationAttendanceRows(next, p.employeeIds); setContext(next); setRows(nextRows); setSaved(nextRows); setReview(false); setImportMessage(''); setAddEmployeeIds([]); setGridEdit(null); setSelectedCells(new Set()); setSelectionMode(null); setSelectionAnchor(null); stateVersion.current++ }
  useEffect(() => { if (p.reviewMonth) setMonth(p.reviewMonth) }, [p.reviewMonth])
  useEffect(() => { p.onReviewMonthChange?.(month) }, [month, p.onReviewMonthChange])
  useEffect(() => {
    const requestScope = scope, id = ++sequence.current
    uploadSequence.current++; uploadBusy.current = false
    setError(''); setImportMessage(''); setLoading(true); setContext(null); setRows([]); setSaved([]); setReview(false); setAddOpen(false); setAddEmployeeIds([]); setUploading(false)
    setGridEdit(null); setSelectedCells(new Set()); setSelectionMode(null); setSelectionAnchor(null); setQuery(''); setRowFilter(''); setBulkDate('')
    const initial = revision === 0 && p.initialContext?.document.clientId === p.clientId && p.initialContext.document.month === month ? p.initialContext : null
    void (initial ? Promise.resolve({ ok: true, data: initial, error: undefined }) : getManualLocationAttendance(p.clientId, month)).then(result => {
      if (currentScope.current !== requestScope || sequence.current !== id) return
      if (!result.ok) throw Error(result.error || 'Location attendance could not be loaded.')
      install(result.data); setLoading(false)
    }).catch(e => { if (currentScope.current === requestScope && sequence.current === id) { setError(e instanceof Error ? e.message : 'Location attendance could not be loaded.'); setLoading(false) } })
    return () => { sequence.current++; uploadSequence.current++ }
  }, [scope, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { currentScope.current = 'unmounted' }, [])
  const employeeMap = useMemo(() => new Map(context?.employees.map(item => [item.employeeId, item]) || []), [context])
  const locationMap = useMemo(() => new Map(context?.locations.map(item => [item.id, item]) || []), [context])
  const groupRows = (values: ManualLocationRow[]) => { const grouped = new Map<number, ManualLocationRow[]>(); for (const row of values) { const group = grouped.get(row.employeeId); if (group) group.push(row); else grouped.set(row.employeeId, [row]) } return grouped }
  const employeeRows = useMemo(() => groupRows(rows), [rows]), savedEmployeeRows = useMemo(() => groupRows(saved), [saved])
  const employee = (id: number) => employeeMap.get(id)
  const locked = (row: ManualLocationRow) => !!employee(row.employeeId)?.lockedPayRunId
  const changedIds = useMemo(() => [...new Set([...employeeRows.keys(), ...savedEmployeeRows.keys()])].filter(id => signature(employeeRows.get(id) || []) !== signature(savedEmployeeRows.get(id) || [])), [employeeRows, savedEmployeeRows])
  const locationRows = selectLocationAttendanceRows(rows, locationId)
  const queriedRows = locationRows.filter(row => !query.trim() || `${employee(row.employeeId)?.employeeName} ${employee(row.employeeId)?.employeeCode} ${locationMap.get(row.workLocationId)?.name}`.toLowerCase().includes(query.trim().toLowerCase()))
  const summary = useMemo(() => {
    const totals: ReturnType<typeof reviewLocationAttendance> = [], issues = new Map<number, string>()
    if (context) for (const [id, parts] of employeeRows) {
      try { totals.push(...reviewLocationAttendance(context, parts, false)) }
      catch (e) { issues.set(id, e instanceof Error ? e.message : 'Review location attendance.') }
    }
    return { totals, issues, issue: changedIds.map(id => issues.get(id)).find(Boolean) || '' }
  }, [context, employeeRows, changedIds])
  const recordedEmployeeIds = useMemo(() => new Set(context?.document.rows.map(row => row.employeeId) || []), [context])
  const policyReviewIds = new Set(context?.needsPolicyReviewEmployeeIds || []), changedEmployeeIds = new Set(changedIds)
  const totalMap = new Map(summary.totals.map(total => [total.employeeId, total]))
  const rowStatus = (row: ManualLocationRow) => summary.issues.has(row.employeeId) || policyReviewIds.has(row.employeeId) ? 'Review' : locked(row) ? 'Saved payroll' : totalMap.get(row.employeeId)?.complete ? 'Ready' : 'Pending'
  const visibleRows = queriedRows.filter(row => !rowFilter || rowStatus(row) === rowFilter)
  const visibleIds = new Set(visibleRows.map(row => row.employeeId))
  const visiblePolicyReviews = context?.needsPolicyReviewEmployeeIds.filter(id => visibleIds.has(id)) || []
  const readyIds = summary.totals.filter(row => visibleIds.has(row.employeeId) && row.complete && !employee(row.employeeId)?.lockedPayRunId
    && recordedEmployeeIds.has(row.employeeId) && !policyReviewIds.has(row.employeeId) && !changedEmployeeIds.has(row.employeeId)).map(row => row.employeeId)
  const reviewIds = [...new Set([...changedIds, ...summary.totals.filter(row => visibleIds.has(row.employeeId) && !employee(row.employeeId)?.lockedPayRunId
    && (policyReviewIds.has(row.employeeId) && recordedEmployeeIds.has(row.employeeId)
      || row.complete && !recordedEmployeeIds.has(row.employeeId))).map(row => row.employeeId)])]
  const reviewedRows = rows.filter(row => reviewIds.includes(row.employeeId))
  const previewScope = context && reviewedRows.length && !summary.issue ? JSON.stringify([scope, context.document.revision,
    reviewIds.map(id => [id, context.employeePolicyVersions[id]]), signature(reviewedRows)]) : ''
  const currentPreviewScope = useRef(previewScope); currentPreviewScope.current = previewScope
  useEffect(() => {
    const id = ++previewSequence.current, requestScope = previewScope
    setPreview(null); setPreviewLoading(!!previewScope)
    if (!context || !previewScope) return
    setError('')
    const timer = window.setTimeout(() => {
      void previewManualLocationAttendance(context, reviewedRows).then(result => {
        if (currentPreviewScope.current !== requestScope || previewSequence.current !== id) return
        if (!result.ok || !result.data) throw Error(result.error || 'Attendance policy preview could not be calculated.')
        setPreview(result.data); setPreviewLoading(false); setError('')
      }).catch(e => { if (currentPreviewScope.current === requestScope && previewSequence.current === id) { setPreviewLoading(false); setError(e instanceof Error ? e.message : 'Attendance policy preview could not be calculated.') } })
    }, 450)
    return () => { window.clearTimeout(timer); previewSequence.current++ }
  }, [previewScope, previewRetry]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { currentPreviewScope.current = 'unmounted'; previewSequence.current++ }, [])
  const mutate = (update: (current: ManualLocationRow[]) => ManualLocationRow[]) => { stateVersion.current++; setPreview(null); setRows(update); setReview(false); setError('') }
  const edit = (row: ManualLocationRow, day: number, value: string) => mutate(current => current.map(item => locationAttendanceKey(item) === locationAttendanceKey(row) ? { ...item, days: { ...item.days, [day]: value } } : item))
  const apply = async () => {
    if (!context || busy.current || uploadBusy.current || !review || !preview || previewLoading || !reviewedRows.length || summary.issue) return
    const requestScope = scope; busy.current = true; setSaving(true); setError('')
    try {
      const result = await saveManualLocationAttendance(context, reviewedRows, preview.reviewHash)
      if (currentScope.current !== requestScope) return
      if (!result.ok) throw Error(result.error || 'Attendance save could not be confirmed. Refresh before retrying.')
      install(result.data); p.onMessage(`${reviewIds.length} employee location attendance reviews saved. Only complete months are ready for payroll.`)
    } catch (e) { if (currentScope.current === requestScope) setError(e instanceof Error ? e.message : 'Attendance save failed.') }
    finally { busy.current = false; if (currentScope.current === requestScope) setSaving(false) }
  }
  const upload = async (files: File[]) => {
    if (!context || busy.current || uploadBusy.current || !files.length) return
    const requestScope = scope, editVersion = stateVersion.current, requestId = ++uploadSequence.current
    uploadBusy.current = true; setUploading(true); setError('')
    try {
      let working = rows
      const allowed = new Set(employeeRows.keys()), affected = new Set<number>()
      for (const file of files) {
        const sheets = await parseImportPreviewSheets(file), sheet = sheets.find(item => item.name === 'Location attendance') || sheets[0]
        if (!sheet) throw Error(`${file.name}: no attendance worksheet was found.`)
        let imported: ManualLocationRow[]
        try { imported = readLocationAttendanceWorkbook(context, working, sheet) }
        catch (e) { throw Error(`${file.name}: ${e instanceof Error ? e.message : 'Review the uploaded grid.'}`) }
        if (imported.some(row => !allowed.has(row.employeeId))) throw Error(`${file.name}: an employee is outside the selected attendance policy scope.`)
        const ids = new Set(imported.map(row => row.employeeId)); ids.forEach(id => affected.add(id))
        working = [...working.filter(row => !ids.has(row.employeeId)), ...imported]
      }
      if (currentScope.current !== requestScope || editVersion !== stateVersion.current || uploadSequence.current !== requestId) return
      mutate(() => working); setImportMessage(`${files.length} file${files.length === 1 ? '' : 's'} merged · ${affected.size} employees. Other locations are retained. Review the combined month before saving.`); setReview(true)
    } catch (e) { if (currentScope.current === requestScope && editVersion === stateVersion.current && uploadSequence.current === requestId) setError(e instanceof Error ? e.message : 'Review the uploaded grid.') }
    finally { if (uploadSequence.current === requestId) { uploadBusy.current = false; if (currentScope.current === requestScope) setUploading(false) } }
  }
  const fillRange = (move = false) => {
    const selected = rows.find(row => locationAttendanceKey(row) === fillKey)
    if (!selected || !context || locked(selected) || from < 1 || to < from || to > context.calendarDays) return
    mutate(current => current.map(row => {
      if (row.employeeId !== selected.employeeId) return row
      const days = { ...row.days }
      for (let day = from; day <= to; day++) {
        if (employee(row.employeeId)?.applicableDays && !employee(row.employeeId)?.applicableDays?.includes(day)) continue
        const policy = locationAttendancePolicyFor(effectiveContext || context, selected.employeeId, selected.workLocationId, day)
        if (policy && !move) continue
        if (locationAttendanceKey(row) === fillKey) days[day] = move && policy ? policy.status : fill
        else if (move) days[day] = 'N/A'
      }
      return { ...row, days }
    }))
  }
  const effectiveContext = useMemo(() => {
    if (!context || !preview) return context
    const ids = new Set(preview.totals.map(total => total.employeeId))
    return { ...context, policyDays: [...context.policyDays.filter(day => !ids.has(day.employeeId)), ...preview.policyDays] }
  }, [context, preview])
  const policyMap = useMemo(() => new Map(context?.policyDays.map(day => [`${day.employeeId}:${day.day}:${day.status}`, day]) || []), [context])
  const previewPolicyMap = useMemo(() => new Map(preview?.policyDays.map(day => [`${day.employeeId}:${day.day}:${day.status}`, day]) || []), [preview])
  const workingBusy = saving || uploading
  useEffect(() => { p.onViewStateChange?.({ dirty: changedIds.length > 0 || review || addOpen, busy: workingBusy || review && previewLoading }) }, [changedIds.length, review, addOpen, workingBusy, previewLoading, p.onViewStateChange])
  const addCandidates = context?.employees.filter(item => !item.lockedPayRunId && employeeRows.has(item.employeeId)) || []
  const matchingCandidates = addCandidates.filter(item => `${item.employeeCode} ${item.employeeName}`.toLowerCase().includes(addSearch.trim().toLowerCase()))
  const existingKeys = new Set(rows.map(locationAttendanceKey))
  const additions = addLocationId ? addEmployeeIds.filter(id => employeeMap.has(id) && employeeRows.has(id) && !employee(id)?.lockedPayRunId && !existingKeys.has(`${id}:${addLocationId}`)) : []
  const addRows = () => {
    if (!context || workingBusy || !addLocationId || !locationMap.has(addLocationId) || !additions.length) return
    const location = addLocationId
    mutate(current => [...current, ...additions.map(employeeId => ({ employeeId, workLocationId: location,
      payrollDivisor: employeeRows.get(employeeId)?.[0]?.payrollDivisor || employee(employeeId)?.payrollDivisor || context.calendarDays,
      days: Object.fromEntries(Array.from({ length: context.calendarDays }, (_, day) => [day + 1, 'N/A'])) }))])
    setLocationId(location); setAddOpen(false); setAddEmployeeIds([]); setAddSearch('')
  }
  const uploadControl = (inReview = false) => <label className={`attendance-file-action ant-btn ant-btn-default${!context || loading || workingBusy ? ' ant-btn-disabled' : ''}`}>
    <input type="file" multiple aria-label={inReview ? 'Add more location attendance files' : 'Upload location day grid'} accept=".xlsx,.csv" disabled={!context || loading || workingBusy} style={{ display: 'none' }} onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; if (files.length) void upload(files) }} />
    <UploadOutlined />{uploading ? 'Reading attendance…' : inReview ? 'Add more files' : 'Upload files & review'}
  </label>
  const toolbar = <div className="attendance-review-toolbar">
    <AttendancePayrollNavigation headerSlot={p.headerControlsSlot === 'attendance-review-page-controls' ? 'attendance-review-navigation-controls' : undefined} onNavigate={p.onPayrollNavigate} month={month} workLocationId={locationId} employeeIds={readyIds} busy={workingBusy} canContinue={!loading && readyIds.length > 0} hasUnsavedChanges={!!changedIds.length} />
    <div className="attendance-review-controls">{p.clientControl}<label className="attendance-review-field attendance-review-location"><span><EnvironmentOutlined /> Work location</span><Select aria-label="Location day grid work location" style={{ minWidth: 0, width: '100%' }} showSearch optionFilterProp="label" value={locationId} disabled={loading || workingBusy} onChange={value => { setLocationId(value); setFillKey(''); setSelectedCells(new Set()); setSelectionAnchor(null); setGridEdit(null) }} options={[{ value: 0, label: 'All locations' }, ...(context?.locations.map(location => ({ value: location.id, label: location.name })) || [])]} /></label><label className="attendance-review-field attendance-review-month"><span><CalendarOutlined /> Payroll month</span><Input type="month" aria-label="Location attendance payroll month" value={month} disabled={workingBusy || !!changedIds.length} onChange={event => setMonth(event.target.value)} /></label>
      <Button className="attendance-review-refresh" aria-label="Refresh location attendance" title="Refresh location attendance" icon={<ReloadOutlined />} disabled={workingBusy || !!changedIds.length} onClick={() => setRevision(value => value + 1)}>Refresh</Button>{p.viewControls}
    </div>
    <div className="attendance-review-actions">
      {!p.viewControls && <Button icon={<ArrowLeftOutlined />} disabled={workingBusy || !!changedIds.length} onClick={p.onBack}>Monthly / daily attendance</Button>}
      <Button icon={<DownloadOutlined />} disabled={!context || loading || workingBusy || !visibleRows.length} onClick={() => { if (context) downloadXlsx(`location-attendance-${month}.xlsx`, locationAttendanceWorkbook(context, visibleRows, { baselineRows: rows })) }}>Download template</Button>
      {uploadControl()}
      <Button icon={<PlusOutlined />} disabled={!context || loading || workingBusy} onClick={() => setAddOpen(true)}>Add employees / location</Button><Button icon={<CheckOutlined />} type="primary" disabled={loading || workingBusy || !reviewIds.length || !!summary.issue} onClick={() => setReview(true)}>Review ({reviewIds.length})</Button>
      <Button icon={<CloseOutlined />} disabled={workingBusy || !changedIds.length} onClick={() => { setRows(saved.map(row => ({ ...row, days: { ...row.days } }))); setReview(false); setError(''); setImportMessage(''); setGridEdit(null); setSelectedCells(new Set()); setSelectionAnchor(null); stateVersion.current++ }}>Cancel edits</Button></div></div>
  const calendarDates = Array.from({ length: context?.calendarDays || 0 }, (_, day) => `${month}-${String(day + 1).padStart(2, '0')}`)
  const calendarRows = new Map(rows.map(row => [locationAttendanceKey(row), row]))
  const calendarKeys = visibleRows.map(locationAttendanceKey)
  const canEditCell = (row: ManualLocationRow, date: string) => {
    const day = Number(date.slice(-2)), coverage = employee(row.employeeId)?.applicableDays
    const policy = effectiveContext && locationAttendancePolicyFor(effectiveContext, row.employeeId, row.workLocationId, day)
    return !workingBusy && !loading && !locked(row) && calendarDates.includes(date) && (!coverage || coverage.includes(day))
      && (!policy || ['', 'P', 'A', 'HD', 'N/A'].includes(normalizeLocationDay(policy.status)))
  }
  const parseCellStatus = (value: string) => {
    const text = value.trim().toUpperCase()
    const status = normalizeLocationDay(({ PRESENT: 'P', ABSENT: 'A', 'HALF DAY': 'HD', 'HALF-DAY': 'HD', 'NOT ASSIGNED': 'N/A' } as Record<string, string>)[text] || text)
    if (!statuses.some(option => option.value === status)) throw Error(`Unknown attendance “${value}”. Use P/1, A/0, HD/0.5, N/A or Pending.`)
    return status
  }
  const applyCellChanges = (changes: { rowKey: string; date: string; value: string }[]) => {
    if (workingBusy || loading) return
    try {
      const validated = changes.map(change => ({ ...change, value: parseCellStatus(change.value) }))
      const updates = new Map<string, Map<number, string>>()
      let skipped = 0
      for (const change of validated) {
        const row = calendarRows.get(change.rowKey)
        if (!row || !canEditCell(row, change.date)) { skipped++; continue }
        const day = Number(change.date.slice(-2)), days = updates.get(change.rowKey) || new Map<number, string>()
        days.set(day, change.value); updates.set(change.rowKey, days)
      }
      const count = [...updates.values()].reduce((total, days) => total + days.size, 0)
      if (!count) { p.onMessage('No editable attendance cells matched. Saved payroll, policy dates and employment dates are protected.', 'warning'); return }
      mutate(current => current.map(row => {
        const days = updates.get(locationAttendanceKey(row))
        return days ? { ...row, days: { ...row.days, ...Object.fromEntries(days) } } : row
      }))
      setGridEdit(null); setSelectedCells(new Set()); setSelectionAnchor(null)
      p.onMessage(`Applied attendance to ${count} cells.${skipped ? ` ${skipped} protected or unavailable cells were skipped.` : ''}`, 'success')
    } catch (e) { setError(e instanceof Error ? e.message : 'Review the pasted attendance values.') }
  }
  const cellClick = (event: ReactMouseEvent<HTMLTableCellElement>, row: ManualLocationRow, date: string) => {
    if (!canEditCell(row, date)) return
    const rowKey = locationAttendanceKey(row), point = { rowKey, date }
    if (selectionMode === 'all' || selectionMode === rowKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      setSelectedCells(current => selectAttendanceCell(current, selectionAnchor, point, calendarKeys, calendarDates, event.shiftKey))
      if (!event.shiftKey || !selectionAnchor) setSelectionAnchor(point)
      setGridEdit(null)
    } else { setSelectionAnchor(point); setGridEdit(point) }
  }
  const selectColumn = (date: string) => {
    if (workingBusy || loading) return
    setSelectedCells(new Set(visibleRows.filter(row => canEditCell(row, date)).map(row => attendanceCellSelectionKey(locationAttendanceKey(row), date))))
    setBulkScope('date'); setBulkDate(date); setGridEdit(null); setSelectionAnchor(calendarKeys.length ? { rowKey: calendarKeys[0], date } : null)
  }
  const selectRow = (row: ManualLocationRow) => {
    const rowKey = locationAttendanceKey(row)
    setSelectedCells(new Set(calendarDates.filter(date => canEditCell(row, date)).map(date => attendanceCellSelectionKey(rowKey, date))))
    setSelectionMode(rowKey); setGridEdit(null); setSelectionAnchor(calendarDates.length ? { rowKey, date: calendarDates[0] } : null)
  }
  const selectedDate = calendarDates.includes(bulkDate) ? bulkDate : calendarDates[0] || ''
  const scopedDates = calendarDates.filter(date => {
    const day = new Date(`${date}T00:00:00`).getDay()
    return bulkScope === 'date' ? date === selectedDate : bulkScope === 'weekends' ? day === 0 || day === 6 : bulkScope === 'saturday' ? day === 6 : bulkScope === 'sunday' ? day === 0 : true
  })
  const applyScope = () => applyCellChanges(visibleRows.flatMap(row => scopedDates.map(date => ({ rowKey: locationAttendanceKey(row), date, value: fill }))))
  const applySelected = () => applyCellChanges(visibleRows.flatMap(row => calendarDates.filter(date => selectedCells.has(attendanceCellSelectionKey(locationAttendanceKey(row), date))).map(date => ({ rowKey: locationAttendanceKey(row), date, value: fill }))))
  const pasteCells = (text: string, row: ManualLocationRow, date: string) => {
    try {
      if (!/[\t\r\n]/.test(text.trim()) && selectedCells.size > 1 && selectedCells.has(attendanceCellSelectionKey(locationAttendanceKey(row), date))) {
        const value = parseCellStatus(text)
        applyCellChanges(visibleRows.flatMap(item => calendarDates.filter(day => selectedCells.has(attendanceCellSelectionKey(locationAttendanceKey(item), day))).map(day => ({ rowKey: locationAttendanceKey(item), date: day, value }))))
        return
      }
      const changes = planAttendancePaste(text, calendarKeys, calendarDates, { rowKey: locationAttendanceKey(row), date }, value => value.trim() ? parseCellStatus(value) : null)
      applyCellChanges(changes)
    } catch (e) { setError(e instanceof Error ? e.message : 'The pasted cells do not fit this attendance calendar.') }
  }
  const getCalendarCell = (row: ManualLocationRow, date: string) => {
    const day = Number(date.slice(-2)), status = normalizeLocationDay(row.days[day]), candidate = previewPolicyMap.get(`${row.employeeId}:${day}:${status}`) || policyMap.get(`${row.employeeId}:${day}:${status}`)
    const policy = candidate && locationPolicyApplies(candidate, row.workLocationId) ? candidate : undefined
    if (employee(row.employeeId)?.applicableDays && !employee(row.employeeId)?.applicableDays?.includes(day)) return { text: 'N/A', cls: 'location-na', title: 'Outside this employee’s employment dates' }
    const cls = status === 'P' ? 'present' : status === 'A' ? 'absent' : status === 'HD' ? 'half' : status === 'N/A' ? 'location-na' : status === 'WO' ? 'weekoff' : status === 'H' ? 'holiday' : status ? 'paid' : 'missing'
    return { text: status === 'HD' ? '0.5' : status || 'Pending', cls,
      title: `${locked(row) ? 'Read-only: saved payroll already exists for this employee. ' : ''}${policy ? `${policy.reason}; present ${policy.present}, payable ${policy.payable}${policy.pending ? '; pending policy evidence' : ''}` : `${employee(row.employeeId)?.employeeCode} · ${locationMap.get(row.workLocationId)?.name} · ${date}: ${status || 'Pending'}`}`,
      hoursText: policy ? previewLoading && changedEmployeeIds.has(row.employeeId) ? 'Calculating' : policy.pending ? 'Pending' : `Pay ${policy.payable}` : undefined }
  }
  const renderCalendarIdentity = (row: ManualLocationRow) => {
    const total = totalMap.get(row.employeeId), part = effectiveContext ? calendarDates.reduce((sum, date) => {
      const units = locationDayUnits(effectiveContext, row, Number(date.slice(-2)))
      return { present: sum.present + units.present, payable: sum.payable + units.payable }
    }, { present: 0, payable: 0 }) : { present: 0, payable: 0 }
    return <div className="employee-cell location-calendar-identity"><strong>{employee(row.employeeId)?.employeeName}</strong><small>{employee(row.employeeId)?.employeeCode}</small><span className="location-calendar-name">{locationMap.get(row.workLocationId)?.name || 'Select a location'}</span>
      <label className="location-calendar-divisor">Monthly divisor <Input aria-label={`${employee(row.employeeId)?.employeeCode} monthly divisor`} type="number" min={1} max={31} step={1} value={row.payrollDivisor} disabled={workingBusy || locked(row)} onChange={event => { const value = Number(event.target.value); mutate(current => current.map(item => item.employeeId === row.employeeId ? { ...item, payrollDivisor: value } : item)) }} /></label>
      <span className="employee-attendance-line"><i>Present {part.present}</i><i>Pay {part.payable}</i><i title={summary.issues.get(row.employeeId)}>{rowStatus(row)}{total?.complete ? '' : ' month'}</i>
        <button type="button" className="row-apply" disabled={workingBusy || locked(row)} onClick={() => applyCellChanges(calendarDates.map(date => ({ rowKey: locationAttendanceKey(row), date, value: fill })))}><CheckOutlined /> Apply row</button>
        <button type="button" className="row-apply row-select-cells" disabled={workingBusy || locked(row)} onClick={() => selectRow(row)}><CheckSquareOutlined /> Select row</button>
        <button type="button" className="row-apply" disabled={workingBusy || locked(row) || (employeeRows.get(row.employeeId)?.length || 0) <= 1} onClick={() => mutate(current => current.filter(item => locationAttendanceKey(item) !== locationAttendanceKey(row)))}><DeleteOutlined /> Remove location</button>
      </span>
    </div>
  }
  return <section className="card payroll-location-attendance manual-location-grid">
    {p.headerControlsSlot ? <PageHeaderPortal slot={p.headerControlsSlot}>{toolbar}</PageHeaderPortal> : toolbar}
    <div className="attendance-review-readiness"><strong>Location-wise attendance · {visibleIds.size} employees · {visibleRows.length} location rows</strong><span>{context?.calendarDays || '—'} calendar days</span><span>Blank = Pending · N/A = other location · 0 = absent · 0.5 = half-day · 1 = present</span></div>
    {importMessage && <Alert type="info" showIcon message={importMessage} />}
    {previewLoading && <span className="attendance-review-edit-hint">Checking current day totals and weekly-off entitlement…</span>}
    {(error || summary.issue) && <Alert type="error" showIcon message={error || summary.issue} />}
    {visiblePolicyReviews.length > 0 && <Alert type="warning" showIcon message={`${visiblePolicyReviews.length} employee reviews need current daily attendance, employment dates or weekly-off policy. Review and save their grid again before payroll.`} />}
    <div className="attendance-next-actions location-calendar-actions">
      <label className="attendance-action-field"><span>Attendance status</span><Select aria-label="Calendar attendance status" disabled={workingBusy} value={fill} onChange={setFill} options={statuses.map(option => ({ ...option, label: option.value === 'P' ? 'Present (1)' : option.value === 'A' ? 'Absent (0)' : option.value === 'HD' ? 'Half-day (0.5)' : option.label }))} /></label>
      <label className="attendance-action-field"><span><CalendarOutlined /> Date scope</span><Select aria-label="Calendar date scope" disabled={workingBusy} value={bulkScope} onChange={setBulkScope} options={bulkScopes} /></label>
      {bulkScope === 'date' && <Input aria-label="Calendar selected date" type="date" value={selectedDate} min={calendarDates[0]} max={calendarDates.at(-1)} disabled={workingBusy} onChange={event => setBulkDate(event.target.value)} />}
      <Button icon={<CheckOutlined />} onClick={applyScope} disabled={workingBusy || !visibleRows.length}>Apply scope</Button>
      <Button icon={<CheckSquareOutlined />} disabled={workingBusy || !visibleRows.length} className={selectionMode === 'all' ? 'cell-selection-action active' : 'cell-selection-action'} onClick={() => { setSelectionMode(current => current === 'all' ? null : 'all'); setGridEdit(null) }}>{selectionMode === 'all' ? 'Selecting cells' : 'Select cells'}</Button>
      <Button icon={<CheckSquareOutlined />} disabled={workingBusy || !visibleRows.length} onClick={() => { setSelectedCells(new Set(visibleRows.flatMap(row => calendarDates.filter(date => canEditCell(row, date)).map(date => attendanceCellSelectionKey(locationAttendanceKey(row), date))))); setGridEdit(null) }}>Select all cells</Button>
      {selectedCells.size > 0 && <Button icon={<CheckOutlined />} className="apply-selected-action" disabled={workingBusy} onClick={applySelected}>Apply selected ({selectedCells.size})</Button>}
      {selectedCells.size > 0 && <Button icon={<CloseOutlined />} disabled={workingBusy} onClick={() => { setSelectedCells(new Set()); setSelectionAnchor(null); setSelectionMode(null) }}>Clear selection</Button>}
    </div>
    <div className="attendance-filterbar location-calendar-filters"><Input aria-label="Search employee or location" prefix={<SearchOutlined />} placeholder="Search employee or location" allowClear value={query} disabled={workingBusy} onChange={event => { setQuery(event.target.value); setSelectedCells(new Set()); setSelectionAnchor(null); setGridEdit(null) }} /><Select aria-label="Location attendance status filter" suffixIcon={<FilterOutlined />} value={rowFilter} disabled={workingBusy} onChange={value => { setRowFilter(value); setSelectedCells(new Set()); setSelectionAnchor(null); setGridEdit(null) }} options={[{ value: '', label: 'All status' }, { value: 'Ready', label: 'Ready' }, { value: 'Pending', label: 'Pending attendance' }, { value: 'Review', label: 'Needs review' }, { value: 'Saved payroll', label: 'Saved payroll' }]} /></div>
    <div className="attendance-table-head"><div><strong>Attendance Calendar</strong><span>{visibleRows.length} location rows · Ctrl/⌘ + click selects cells · Shift selects a range · click a date header to select its column · paste cells from Excel</span></div></div>
    <details className="location-calendar-move"><summary><SwapOutlined /> Move location dates</summary><div className="location-grid-range"><Select aria-label="Location row to fill" showSearch optionFilterProp="label" placeholder="Choose employee / location row" value={fillKey || undefined} style={{ minWidth: 230, flex: 1 }} options={visibleRows.filter(row => !locked(row)).map(row => ({ value: locationAttendanceKey(row), label: `${employee(row.employeeId)?.employeeCode} · ${employee(row.employeeId)?.employeeName} · ${locationMap.get(row.workLocationId)?.name}` }))} onChange={setFillKey} disabled={workingBusy} />
      <label>From <Input type="number" aria-label="Fill from day" min={1} max={context?.calendarDays || 31} value={from} onChange={event => setFrom(Number(event.target.value))} /></label><label>To <Input type="number" aria-label="Fill to day" min={from} max={context?.calendarDays || 31} value={to} onChange={event => setTo(Number(event.target.value))} /></label><Select aria-label="Fill attendance status" value={fill} onChange={setFill} options={statuses} style={{ width: 108 }} disabled={workingBusy} />
      <Button icon={<CheckOutlined />} disabled={workingBusy || !fillKey} onClick={() => fillRange()}>Fill range</Button><Button icon={<SwapOutlined />} disabled={workingBusy || !fillKey} title="Assign the selected dates to this row and mark other locations N/A. Saved policy-calendar statuses move with the date." onClick={() => fillRange(true)}>Move dates here</Button></div></details>
    <AttendanceCalendarGrid rows={visibleRows} dates={calendarDates} getRowKey={locationAttendanceKey} renderIdentity={renderCalendarIdentity}
      selectionToken={selectedCells}
      ariaLabel="Location attendance calendar" emptyText={loading ? 'Loading location attendance…' : 'No employees match this attendance review.'} disabled={workingBusy || loading}
      getRowClassName={row => `attendance-grid-${summary.issues.has(row.employeeId) ? 'danger' : rowStatus(row) === 'Ready' ? 'ready' : 'warn'}`}
      getCell={getCalendarCell} isSelected={(row, date) => selectedCells.has(attendanceCellSelectionKey(locationAttendanceKey(row), date))}
      isEditing={(row, date) => gridEdit?.rowKey === locationAttendanceKey(row) && gridEdit.date === date}
      renderEditor={(row, date) => <Select autoFocus defaultOpen aria-label={`${employee(row.employeeId)?.employeeCode} ${date} location ${row.workLocationId}`} value={normalizeLocationDay(row.days[Number(date.slice(-2))])} options={statuses} disabled={!canEditCell(row, date)} onChange={value => { edit(row, Number(date.slice(-2)), value); setGridEdit(null) }} onBlur={() => setGridEdit(null)} />}
      onCellClick={cellClick} onDateClick={selectColumn} selectedDate={bulkScope === 'date' ? selectedDate : undefined} selectionMode={selectionMode !== null}
      isCellDisabled={(row, date) => !canEditCell(row, date)} onPasteCells={pasteCells} onClearCells={(row, date) => pasteCells('Pending', row, date)}
      onKeyboardSelect={(row, date, extend, origin) => { const point = { rowKey: locationAttendanceKey(row), date }, anchor = selectionAnchor || (extend && origin ? { rowKey: locationAttendanceKey(origin.row), date: origin.date } : null); if (extend) setSelectedCells(current => selectAttendanceCell(current, anchor, point, calendarKeys, calendarDates, true)); if (!extend || !selectionAnchor) setSelectionAnchor(extend && anchor ? anchor : point); setGridEdit(null) }} />
    <Drawer title="Add employees to a location" open={addOpen} width="min(560px,96vw)" onClose={() => setAddOpen(false)} footer={<Space wrap><Button icon={<CloseOutlined />} disabled={workingBusy} onClick={() => setAddOpen(false)}>Close</Button><Button icon={<PlusOutlined />} type="primary" disabled={workingBusy || !additions.length} onClick={addRows}>Add location rows ({additions.length})</Button></Space>}>
      <p>Select employees once, then enter their dates in the grid or download the template. Existing locations and attendance are kept.</p>
      <div className="location-grid-add-fields">
        <label><span>Employees</span><Select mode="multiple" maxTagCount="responsive" style={{ width: '100%' }} aria-label="Employees for new location" showSearch optionFilterProp="label" placeholder="Search employee name or code" value={addEmployeeIds} disabled={workingBusy} onSearch={setAddSearch} onChange={setAddEmployeeIds} options={addCandidates.map(item => ({ value: item.employeeId, label: `${item.employeeCode} · ${item.employeeName}` }))} /></label>
        <Space wrap><Button icon={<CheckSquareOutlined />} size="small" disabled={workingBusy || !matchingCandidates.length} onClick={() => setAddEmployeeIds(current => [...new Set([...current, ...matchingCandidates.map(item => item.employeeId)])])}>Select all matching ({matchingCandidates.length})</Button><Button icon={<CloseOutlined />} size="small" disabled={workingBusy || !addEmployeeIds.length} onClick={() => setAddEmployeeIds([])}>Clear selection</Button><span>{addEmployeeIds.length} selected</span></Space>
        <label><span>Work location</span><Select style={{ width: '100%' }} aria-label="New work location" showSearch optionFilterProp="label" placeholder="Work location" value={addLocationId} disabled={workingBusy} onChange={setAddLocationId} options={context?.locations.map(location => ({ value: location.id, label: `${location.name}${location.city ? ` · ${location.city}` : ''}${location.state ? ` · ${location.state}` : ''}` }))} /></label>
        {!!addLocationId && addEmployeeIds.length > additions.length && <span>{addEmployeeIds.length - additions.length} selected employees already have this location or are unavailable. Their rows will be kept.</span>}
      </div>
    </Drawer>
    <Drawer title="Review location attendance" open={review} width="min(860px,96vw)" closable={!workingBusy} maskClosable={!workingBusy} onClose={() => setReview(false)} footer={<Space wrap>{uploadControl(true)}<Button icon={<CloseOutlined />} disabled={workingBusy} onClick={() => setReview(false)}>Close</Button><Button icon={<CheckOutlined />} type="primary" loading={saving || previewLoading} disabled={uploading || !preview || previewLoading || !reviewedRows.length || !!summary.issue} onClick={() => void apply()}>Save review ({reviewIds.length} employees)</Button></Space>}>
      <p>{month} · one employee monthly summary across all locations. Pending months retain their draft; no ready monthly totals are published until every location/date is explicit.</p>{importMessage && <Alert type="info" showIcon message={importMessage} />}{(error || summary.issue) && <Alert type="error" showIcon message={error || summary.issue} />}{!preview && !previewLoading && !summary.issue && <Button icon={<ReloadOutlined />} disabled={workingBusy} onClick={() => setPreviewRetry(value => value + 1)}>Retry calculation</Button>}<DataTable loading={previewLoading} rows={preview?.totals || []} getRowId={row => row.employeeId} hideExport columns={[{ key: 'employee', label: 'Employee', value: row => `${employee(row.employeeId)?.employeeCode} · ${employee(row.employeeId)?.employeeName}` }, { key: 'payrollDivisor', label: 'Shared divisor' }, { key: 'presentDays', label: 'Present' }, { key: 'payableDays', label: 'Payable' }, { key: 'status', label: 'Result', value: row => row.complete ? 'Ready for payroll' : 'Draft only · pending' }]} />
    </Drawer>
  </section>
}
