import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Checkbox, Drawer, Input, Space, Tag } from 'antd'
import { CalendarOutlined, CloseOutlined, DownloadOutlined, EnvironmentOutlined, ReloadOutlined, SaveOutlined, UndoOutlined, UploadOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import AttendanceApprovalNotice from './AttendanceApprovalNotice'
import AttendancePayrollNavigation, { type AttendancePayrollNavigate } from './AttendancePayrollNavigation'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { getMonthlyAttendanceResult, saveMonthlyAttendance } from '../services/leaveAttendanceService'
import type { LocationAttendanceRow } from '../services/payrollLocationService'
import type { EmployeeMonthlyAttendance } from '../types/payroll'
import type { ToastType } from './ToastProvider'
import { parseImportPreviewSheets } from '../utils/importPreview'
import { prepareMonthlyAttendanceImport } from '../utils/monthlyAttendanceImport'
import { buildMonthlyAttendanceWorkbook } from '../utils/monthlyAttendanceWorkbook'
import { downloadXlsx } from '../utils/xlsx'
import { getWorkLocationsResult } from '../services/settingsService'

type Props = { clientId: number; reviewMonth?: string; onReviewMonthChange?: (month: string) => void; clientControl?: ReactNode; headerControlsSlot?: string;
  metadata: LocationAttendanceRow[]; navigationLocationId: number; onPayrollNavigate?: AttendancePayrollNavigate; onMessage: (message: string, type?: ToastType) => void; onOpenLocationGrid?: () => void; viewControls?: ReactNode; onViewStateChange?: (state: { dirty: boolean; busy: boolean }) => void }
type DayField = 'workingDays' | 'presentDays' | 'payableDays'
type Inputs = Record<DayField, string>
type CellSaveState = { status: 'editing' | 'saving' | 'saved' | 'error'; field?: DayField; message?: string }
type CellSaveJob = { scope: string; generation: number; clientId: number; month: string; row: EmployeeMonthlyAttendance; version: number; field: DayField; allowBeforeJoiningDate: boolean }

export default function MonthlyAttendanceInputs(p: Props) {
  const [month, setMonth] = useState(p.reviewMonth || new Date().toISOString().slice(0, 7))
  const [rows, setRows] = useState<EmployeeMonthlyAttendance[]>([]), [edits, setEdits] = useState<Record<number, Inputs>>({})
  const [draft, setDraft] = useState<EmployeeMonthlyAttendance[] | null>(null)
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [autoSaving, setAutoSaving] = useState(false), [cellSaves, setCellSaves] = useState<Record<number, CellSaveState>>({})
  const [allowBeforeJoiningDate, setAllowBeforeJoiningDate] = useState(false)
  const earlierJoining = useRef(false)
  const rowValues = useRef(rows), editValues = useRef(edits)
  rowValues.current = rows; editValues.current = edits
  const editVersions = useRef<Record<number, number>>({})
  const cellQueue = useRef(new Map<number, CellSaveJob>()), inFlight = useRef<CellSaveJob | null>(null), draining = useRef(false)
  const [revision, setRevision] = useState(0)
  const sequence = useRef(0), busy = useRef(false), importSequence = useRef(0)
  const scope = JSON.stringify([p.clientId, month, p.navigationLocationId, p.metadata.map(row => [row.employeeId, row.employeeTemplateId, row.rulesHash, row.lockedPayRunId, row.issue])])
  const activeScope = useRef(scope); activeScope.current = scope
  const editScope = useRef(''); editScope.current = JSON.stringify(edits)
  const metadata = (id: number) => p.metadata.find(row => row.employeeId === id)
  const locationName = (row: EmployeeMonthlyAttendance) => p.metadata.find(item => item.employeeId === row.employeeId && item.workLocationId === row.workLocationId)?.workLocationName || ''
  const readOnlyReason = (row: EmployeeMonthlyAttendance) => {
    const meta = metadata(row.employeeId)
    return !meta ? 'Employee is outside the selected attendance scope.' : meta.issue || (meta.lockedPayRunId ? 'Attendance is locked by saved payroll.' : row.sourceType.trim().toLowerCase() === 'manuallocation' ? 'Edit dates in Location calendar.' : '')
  }
  const inputs = (row: EmployeeMonthlyAttendance): Inputs => {
    return { workingDays: String(row.workingDays > 0 ? row.workingDays : metadata(row.employeeId)?.payrollDays || 0),
      presentDays: row.presentDays == null ? '' : String(row.presentDays), payableDays: row.workingDays <= 0 && row.presentDays == null ? '' : String(row.payableDays) }
  }
  const updateEdits = (next: Record<number, Inputs>) => { editValues.current = next; editScope.current = JSON.stringify(next); setEdits(next) }
  const currentCellJob = (job: CellSaveJob | null) => !!job && job.scope === activeScope.current && job.generation === sequence.current
  const pendingCellSave = () => currentCellJob(inFlight.current) || [...cellQueue.current.values()].some(currentCellJob)
  const updateAutoSaving = () => setAutoSaving(pendingCellSave())
  const changes = rows.filter(row => edits[row.employeeId] && (Object.keys(edits[row.employeeId]) as DayField[]).some(field => edits[row.employeeId][field] !== inputs(row)[field]))
  useEffect(() => { p.onViewStateChange?.({ dirty: changes.length > 0 || !!draft, busy: saving || autoSaving || uploading || downloading }) }, [changes.length, draft, saving, autoSaving, uploading, downloading, p.onViewStateChange])
  useEffect(() => { if (p.reviewMonth) setMonth(p.reviewMonth) }, [p.reviewMonth])
  useEffect(() => { p.onReviewMonthChange?.(month) }, [month, p.onReviewMonthChange])
  useEffect(() => {
    const requested = scope, id = ++sequence.current
    activeScope.current = requested
    earlierJoining.current = false; setAllowBeforeJoiningDate(false)
    cellQueue.current.clear(); editVersions.current = {}; rowValues.current = []
    setLoading(true); setRows([]); updateEdits({}); setCellSaves({}); setDraft(null); setError(''); setUploading(false); setDownloading(false); updateAutoSaving()
    void getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId).then(result => {
      if (activeScope.current !== requested || sequence.current !== id) return
      if (!result.ok) throw Error(result.error || 'Monthly attendance could not be loaded.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      setRows(result.data.filter(row => ids.has(row.employeeId) && row.month === month)); setLoading(false)
    }).catch(e => { if (activeScope.current === requested && sequence.current === id) { setLoading(false); setError(e instanceof Error ? e.message : 'Monthly attendance could not be loaded.') } })
    return () => { sequence.current += 1; activeScope.current = 'inactive' }
  }, [scope, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { activeScope.current = 'unmounted'; cellQueue.current.clear() }, [])

  const validatedCellRow = (row: EmployeeMonthlyAttendance, values: Inputs, field: DayField): { row: EmployeeMonthlyAttendance } | { field: DayField; message: string } => {
    const reason = readOnlyReason(row)
    if (reason) return { field, message: reason }
    for (const name of ['workingDays', 'presentDays', 'payableDays'] as DayField[]) {
      if (!values[name].trim()) return { field: name, message: name === 'presentDays' ? 'Enter verified Present days; use 0 only when confirmed.' : `Enter ${name === 'workingDays' ? 'Payroll' : 'Payable'} days, including 0 when intended.` }
    }
    const workingDays = Number(values.workingDays)
    if (!Number.isInteger(workingDays) || workingDays < 1 || workingDays > 31) return { field: 'workingDays', message: 'Enter a whole payroll divisor from 1 to 31.' }
    for (const name of ['presentDays', 'payableDays'] as const) {
      const value = Number(values[name])
      if (!Number.isFinite(value) || value < 0 || value > workingDays || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001)
        return { field: name, message: `Enter ${name === 'presentDays' ? 'Present' : 'Payable'} days from 0 to ${workingDays}, with up to two decimals.` }
    }
    const presentDays = Number(values.presentDays), payableDays = Number(values.payableDays)
    return { row: { ...row, month, workingDays, presentDays, payableDays, lopDays: Math.round((workingDays - payableDays) * 100) / 100,
      sourceType: 'Monthly', actualPresenceKnown: true, remarks: row.remarks || 'Monthly attendance.' } }
  }
  const drainCellSaves = async () => {
    if (draining.current) return
    draining.current = true
    try {
      while (cellQueue.current.size) {
        const next = cellQueue.current.entries().next().value
        if (!next) break
        const [employeeId, job] = next
        cellQueue.current.delete(employeeId)
        if (!currentCellJob(job)) continue
        inFlight.current = job; updateAutoSaving()
        if (editVersions.current[employeeId] === job.version) setCellSaves(current => ({ ...current, [employeeId]: { status: 'saving', field: job.field } }))
        try {
          const result = await saveMonthlyAttendance(job.clientId, job.month, [job.row], { background: true, allowBeforeJoiningDate: job.allowBeforeJoiningDate })
          if (!currentCellJob(job)) continue
          if (!result.ok) throw Error(result.error || 'Save could not be confirmed. Leave this cell again to retry.')
          const saved = result.data.find(row => row.employeeId === employeeId && row.month === job.month && row.workLocationId === job.row.workLocationId)
          if (!saved || saved.workingDays !== job.row.workingDays || saved.presentDays !== job.row.presentDays || saved.payableDays !== job.row.payableDays)
            throw Error('Save response did not confirm these days. Leave this cell again to retry, or refresh attendance.')
          const nextRows = rowValues.current.map(row => row.employeeId === employeeId ? saved : row)
          rowValues.current = nextRows; setRows(nextRows)
          // A slower response must never replace text entered after this blur.
          if (editVersions.current[employeeId] === job.version) {
            const nextEdits = { ...editValues.current }; delete nextEdits[employeeId]; updateEdits(nextEdits)
            setCellSaves(current => ({ ...current, [employeeId]: { status: 'saved', field: job.field } }))
          }
        } catch (failure) {
          if (currentCellJob(job)) setCellSaves(current => ({ ...current, [employeeId]: { status: 'error', field: job.field,
            message: failure instanceof Error ? failure.message : 'Attendance could not be saved. Leave this cell again to retry.' } }))
        } finally { inFlight.current = null; if (activeScope.current !== 'unmounted') updateAutoSaving() }
      }
    } finally { draining.current = false; if (activeScope.current !== 'unmounted') updateAutoSaving() }
  }
  const saveCellOnBlur = (employeeId: number, field: DayField, cellScope: string, generation: number) => {
    if (activeScope.current !== cellScope || sequence.current !== generation || loading || busy.current || uploading || draft) return
    const row = rowValues.current.find(row => row.employeeId === employeeId), values = editValues.current[employeeId]
    if (!row || !values) return
    const checked = validatedCellRow(row, values, field)
    if ('message' in checked) { setCellSaves(current => ({ ...current, [employeeId]: { status: 'error', field: checked.field, message: checked.message } })); return }
    const version = editVersions.current[employeeId] || 0
    if (currentCellJob(inFlight.current) && inFlight.current?.row.employeeId === employeeId && inFlight.current.version === version) return
    if (!currentCellJob(inFlight.current) || inFlight.current?.row.employeeId !== employeeId) {
      if (row.workingDays === checked.row.workingDays && row.presentDays === checked.row.presentDays && row.payableDays === checked.row.payableDays) {
        cellQueue.current.delete(employeeId)
        const nextEdits = { ...editValues.current }; delete nextEdits[employeeId]; updateEdits(nextEdits)
        setCellSaves(current => ({ ...current, [employeeId]: { status: 'saved', field } })); updateAutoSaving(); return
      }
    }
    cellQueue.current.set(employeeId, { scope: cellScope, generation, clientId: p.clientId, month, row: checked.row, version, field, allowBeforeJoiningDate: earlierJoining.current })
    setCellSaves(current => ({ ...current, [employeeId]: { status: 'saving', field } })); updateAutoSaving()
    void drainCellSaves()
  }
  const apply = async () => {
    if (!draft || busy.current || pendingCellSave()) return
    const requested = activeScope.current
    busy.current = true; setSaving(true); setError('')
    try {
      const result = await saveMonthlyAttendance(p.clientId, month, draft, { allowBeforeJoiningDate: earlierJoining.current })
      if (activeScope.current !== requested) return
      if (!result.ok) throw Error(result.error || 'Save could not be confirmed. Refresh before retrying.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      const refreshed = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
      if (draft.some(row => !refreshed.some(saved => saved.employeeId === row.employeeId))) throw Error('Save response did not include every reviewed employee. Refresh attendance before retrying.')
      rowValues.current = refreshed; setRows(refreshed); updateEdits({}); setCellSaves({}); setDraft(null)
      p.onMessage(`${draft.length} employee monthly attendance rows saved.`)
    } catch (e) { if (activeScope.current === requested) setError(e instanceof Error ? e.message : 'Monthly attendance save could not be confirmed.') }
    finally { busy.current = false; if (activeScope.current !== 'unmounted') setSaving(false) }
  }
  const importFile = async (file: File) => {
    if (loading || busy.current || pendingCellSave() || uploading || changes.length || draft) return
    const requested = activeScope.current, editVersion = editScope.current, id = ++importSequence.current
    setError('')
    setUploading(true)
    try {
      const sheets = await parseImportPreviewSheets(file), sheet = sheets.find(item => item.name === 'Attendance') || sheets[0]
      if (!sheet) throw Error('No attendance worksheet found.')
      const reviewed = prepareMonthlyAttendanceImport([sheet.headers, ...sheet.rows], rows.map(row => ({ ...row, workLocationName: locationName(row) })), month)
      if (reviewed.some(row => !Number.isInteger(row.workingDays))) throw Error('Enter whole payroll days from 1 to 31 in the monthly attendance template.')
      for (const row of reviewed) {
        const reason = readOnlyReason(rows.find(saved => saved.employeeId === row.employeeId) || row)
        if (reason) throw Error(`${row.employeeName}: ${reason}`)
      }
      if (activeScope.current !== requested || editScope.current !== editVersion || importSequence.current !== id) return
      setDraft(reviewed)
    } catch (e) { if (activeScope.current === requested && editScope.current === editVersion && importSequence.current === id) setError(e instanceof Error ? e.message : 'Review the monthly attendance upload.') }
    finally { if (activeScope.current === requested && importSequence.current === id) setUploading(false) }
  }
  const downloadTemplate = async () => {
    if (downloading || loading || saving || pendingCellSave()) return
    const requested = activeScope.current
    setDownloading(true)
    try {
      const result = await getWorkLocationsResult()
      if (activeScope.current !== requested) return
      if (!result.ok) throw Error(result.error || 'Work locations could not be read for the attendance template.')
      const locations = new Map(result.data.filter(location => location.clientId === p.clientId).map(location => [location.id, location]))
      downloadXlsx(`monthly-attendance-${month}.xlsx`, buildMonthlyAttendanceWorkbook(rows.map(row => ({ ...row,
        hasRecordedAttendance: row.workingDays > 0, workingDays: Number(inputs(row).workingDays), workLocationName: locationName(row), workLocationState: locations.get(row.workLocationId)?.state || '',
      })), month))
    } catch (e) { if (activeScope.current === requested) setError(e instanceof Error ? e.message : 'Attendance template could not be downloaded.') }
    finally { if (activeScope.current === requested) setDownloading(false) }
  }
  const dayCell = (row: EmployeeMonthlyAttendance, field: DayField) => {
    const cellScope = activeScope.current, generation = sequence.current, state = cellSaves[row.employeeId]
    const issue = state?.status === 'error' && state.field === field ? state.message : undefined
    const messageId = `monthly-days-${p.clientId}-${month}-${row.employeeId}-${field}`
    return <div className="monthly-attendance-day-cell"><Input type="number" className="attendance-day-input" min={field === 'workingDays' ? 1 : 0} max={31} step={field === 'workingDays' ? 1 : 0.01}
      aria-label={`${row.employeeName} ${field}`} aria-invalid={!!issue} aria-describedby={issue ? messageId : undefined} status={issue ? 'error' : undefined}
      title={readOnlyReason(row) || issue || undefined} disabled={loading || saving || uploading || !!draft || !!readOnlyReason(row)}
      value={(edits[row.employeeId] || inputs(row))[field]} onChange={event => {
        if (activeScope.current !== cellScope || sequence.current !== generation || loading || busy.current || uploading || draft || readOnlyReason(row)) return
        const value = event.target.value
        editVersions.current[row.employeeId] = (editVersions.current[row.employeeId] || 0) + 1
        cellQueue.current.delete(row.employeeId)
        updateEdits({ ...editValues.current, [row.employeeId]: { ...(editValues.current[row.employeeId] || inputs(row)), [field]: value, ...(field === 'presentDays' ? { payableDays: value } : {}) } })
        setCellSaves(current => ({ ...current, [row.employeeId]: { status: 'editing', field } })); setError(''); updateAutoSaving()
      }} onFocus={event => { if (issue) event.currentTarget.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }}
      onBlur={() => saveCellOnBlur(row.employeeId, field, cellScope, generation)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} />
      {issue && <small id={messageId} role="alert">{issue}</small>}
      {!issue && state?.field === field && (state.status === 'saving' || state.status === 'saved') && <small className={`monthly-attendance-cell-${state.status}`} role="status">{state.status === 'saving' ? 'Saving…' : 'Saved'}</small>}</div>
  }
  const rowStatus = (row: EmployeeMonthlyAttendance) => {
    const reason = readOnlyReason(row)
    if (reason) return metadata(row.employeeId)?.lockedPayRunId ? `Saved payroll #${metadata(row.employeeId)?.lockedPayRunId}` : row.sourceType.trim().toLowerCase() === 'manuallocation' ? 'Edit dates in Location calendar' : reason
    const state = cellSaves[row.employeeId]?.status
    return state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved' : state === 'editing' ? 'Unsaved changes' : state === 'saved' ? 'Saved' : row.presentDays == null || row.workingDays <= 0 ? 'Pending days' : 'Recorded'
  }
  const confirmEarlierJoining = async (checked: boolean) => {
    if (loading || saving || pendingCellSave() || uploading) return
    earlierJoining.current = checked; setAllowBeforeJoiningDate(checked)
    if (!checked) return
    const requested = activeScope.current, generation = sequence.current
    setLoading(true); setError('')
    try {
      const result = await getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId, true)
      if (activeScope.current !== requested || sequence.current !== generation) return
      if (!result.ok) throw Error(result.error || 'Earlier-joining employees could not be loaded. Retry this option.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      const refreshed = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
      rowValues.current = refreshed; setRows(refreshed)
    } catch (failure) {
      if (activeScope.current === requested && sequence.current === generation) {
        earlierJoining.current = false; setAllowBeforeJoiningDate(false)
        setError(failure instanceof Error ? failure.message : 'Earlier-joining employees could not be loaded.')
      }
    } finally { if (activeScope.current === requested && sequence.current === generation) setLoading(false) }
  }
  const joiningDateControl = () => <div style={{ marginBlock: 8 }}>
    <span onMouseDown={event => event.preventDefault()}><Checkbox checked={allowBeforeJoiningDate} disabled={loading || saving || autoSaving || uploading}
      onChange={event => { void confirmEarlierJoining(event.target.checked) }}>Allow attendance before recorded joining date</Checkbox></span>
    <small style={{ display: 'block', color: 'var(--hrms-muted, #756e85)', marginTop: 4 }}>Confirm the employee actually worked earlier. Applies only to saved employee rows in {month}; the recorded joining date stays unchanged.</small>
  </div>
  const toolbar = <div className="attendance-review-toolbar">
    <AttendancePayrollNavigation headerSlot={p.headerControlsSlot === 'attendance-review-page-controls' ? 'attendance-review-navigation-controls' : undefined} onNavigate={p.onPayrollNavigate} month={month} workLocationId={p.navigationLocationId} employeeIds={rows.map(row => row.employeeId)} busy={saving || autoSaving || uploading} canContinue={!loading && !!rows.length} hasUnsavedChanges={changes.length > 0 || !!draft} />
    <div className="attendance-review-controls">{p.clientControl}<label className="attendance-review-field attendance-review-month"><span><CalendarOutlined /> Payroll month</span><Input type="month" disabled={saving || autoSaving || uploading} value={month} onChange={event => setMonth(event.target.value)} /></label>
      <Button className="attendance-review-refresh" aria-label="Refresh review" title="Refresh review" icon={<ReloadOutlined />} disabled={saving || autoSaving || uploading || !!changes.length || !!draft} onClick={() => setRevision(value => value + 1)}>Refresh review</Button>{p.viewControls}
    </div>
    <div className="attendance-review-actions">
      {!p.viewControls && p.onOpenLocationGrid && <Button icon={<EnvironmentOutlined />} disabled={saving || autoSaving || !!changes.length || !!draft} onClick={p.onOpenLocationGrid}>Location-wise attendance</Button>}
      <Button icon={<DownloadOutlined />} loading={downloading} disabled={loading || saving || autoSaving || downloading || !!changes.length || !!draft || !rows.length} onClick={downloadTemplate}>Download template</Button>
      <label className={`attendance-file-action ant-btn ant-btn-default${loading || saving || autoSaving || uploading || changes.length || draft ? ' ant-btn-disabled' : ''}`}><input style={{ display: 'none' }} aria-label="Upload monthly attendance" type="file" accept=".xlsx,.csv" disabled={loading || saving || autoSaving || uploading || !!changes.length || !!draft} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file) }} /><UploadOutlined />{uploading ? 'Reading attendance…' : 'Upload & review'}</label>
      <Button icon={<UndoOutlined />} disabled={saving || autoSaving || uploading || !Object.keys(edits).length} onClick={() => { updateEdits({}); setCellSaves({}); setDraft(null); setError('') }}>Cancel edits</Button></div></div>
  return <section className="card payroll-location-attendance monthly-attendance-inputs">
    <AttendanceApprovalNotice clientId={p.clientId} month={month} />
    {p.headerControlsSlot ? <PageHeaderPortal slot={p.headerControlsSlot}>{toolbar}</PageHeaderPortal> : toolbar}
    <div className="attendance-review-readiness"><strong>{rows.length} employees</strong><span>Monthly attendance</span><span className="attendance-review-edit-hint">Leave a cell to save. Present fills Payable; LOP is calculated.</span></div>
    {joiningDateControl()}
    {error && <Alert type="error" showIcon message={error} />}
    <DataTable rows={rows} fillHeight hideExport loading={loading} getRowId={row => row.employeeId} rowLabel="employees" emptyText={error ? 'Attendance could not be loaded. Review the message above.' : 'No employees belong to this attendance scope.'} columns={[
      { key: 'employeeName', label: 'Employee', width: 220, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>{row.employeeName}<small>{row.employeeCode}</small></> },
      { key: 'workLocationId', label: 'Location', width: 180, value: locationName },
      { key: 'salaryTemplate', label: 'Salary template', width: 260, value: row => metadata(row.employeeId)?.employeeTemplateName || metadata(row.employeeId)?.templateName, wrap: true },
      { key: 'workingDays', label: 'Payroll days', width: 130, wrap: true, render: row => dayCell(row, 'workingDays') },
      { key: 'presentDays', label: 'Present', width: 130, wrap: true, render: row => dayCell(row, 'presentDays') },
      { key: 'payableDays', label: 'Payable', width: 130, wrap: true, render: row => dayCell(row, 'payableDays') },
      { key: 'status', label: 'Status / next step', width: 280, wrap: true, value: rowStatus,
        render: row => <Tag title={cellSaves[row.employeeId]?.message} color={cellSaves[row.employeeId]?.status === 'error' ? 'error' : cellSaves[row.employeeId]?.status === 'saving' ? 'processing' : cellSaves[row.employeeId]?.status === 'saved' ? 'success' : row.presentDays == null || row.workingDays <= 0 ? 'gold' : undefined}>{rowStatus(row)}</Tag> },
    ]} />
    <Drawer title="Review monthly attendance" open={!!draft} width="min(820px,96vw)" onClose={() => { if (!saving) setDraft(null) }} closable={!saving} maskClosable={!saving}
      footer={<Space><Button icon={<CloseOutlined />} disabled={saving} onClick={() => setDraft(null)}>Close</Button><Button icon={<SaveOutlined />} data-testid="monthly-attendance-apply" type="primary" disabled={!draft || saving} loading={saving} onClick={() => void apply()}>Apply attendance ({draft?.length || 0})</Button></Space>}>
      <p>{month} · {draft?.length || 0} reviewed employee monthly totals.</p>{joiningDateControl()}{error && <Alert type="error" showIcon message={error} />}
      <DataTable rows={draft || []} getRowId={row => row.employeeId} hideExport columns={[{ key: 'employeeName', label: 'Employee' }, { key: 'employeeCode', label: 'Code' }, { key: 'workingDays', label: 'Payroll days' }, { key: 'presentDays', label: 'Present' }, { key: 'payableDays', label: 'Payable' }, { key: 'lopDays', label: 'LOP' }]} />
    </Drawer>
  </section>
}
