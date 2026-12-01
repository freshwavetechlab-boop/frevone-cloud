import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Drawer, Input, Space, Tag } from 'antd'
import { CalendarOutlined, CheckCircleOutlined, CloseOutlined, DownloadOutlined, EnvironmentOutlined, ReloadOutlined, SaveOutlined, UndoOutlined, UploadOutlined } from '@ant-design/icons'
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

export default function MonthlyAttendanceInputs(p: Props) {
  const [month, setMonth] = useState(p.reviewMonth || new Date().toISOString().slice(0, 7))
  const [rows, setRows] = useState<EmployeeMonthlyAttendance[]>([]), [edits, setEdits] = useState<Record<number, Inputs>>({})
  const [draft, setDraft] = useState<EmployeeMonthlyAttendance[] | null>(null)
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [downloading, setDownloading] = useState(false)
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
  const changes = rows.filter(row => edits[row.employeeId] && (Object.keys(edits[row.employeeId]) as DayField[]).some(field => edits[row.employeeId][field] !== inputs(row)[field]))
  useEffect(() => { p.onViewStateChange?.({ dirty: changes.length > 0 || !!draft, busy: saving || uploading || downloading }) }, [changes.length, draft, saving, uploading, downloading, p.onViewStateChange])
  useEffect(() => { if (p.reviewMonth) setMonth(p.reviewMonth) }, [p.reviewMonth])
  useEffect(() => { p.onReviewMonthChange?.(month) }, [month, p.onReviewMonthChange])
  useEffect(() => {
    const requested = scope, id = ++sequence.current
    setLoading(true); setRows([]); setEdits({}); setDraft(null); setError(''); setUploading(false); setDownloading(false)
    void getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId).then(result => {
      if (activeScope.current !== requested || sequence.current !== id) return
      if (!result.ok) throw Error(result.error || 'Monthly attendance could not be loaded.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      setRows(result.data.filter(row => ids.has(row.employeeId) && row.month === month)); setLoading(false)
    }).catch(e => { if (activeScope.current === requested && sequence.current === id) { setLoading(false); setError(e instanceof Error ? e.message : 'Monthly attendance could not be loaded.') } })
    return () => { sequence.current += 1; activeScope.current = 'inactive' }
  }, [scope, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { activeScope.current = 'unmounted' }, [])

  const review = () => {
    if (busy.current) return
    setError('')
    try {
      const reviewed = changes.map(row => {
        const values = edits[row.employeeId] || inputs(row)
        const reason = readOnlyReason(row)
        if (reason) throw Error(`${row.employeeName}: ${reason}`)
        if (Object.values(values).some(value => !value.trim())) throw Error(`${row.employeeName}: enter payroll, present and payable days. Enter 0 when intended.`)
        const [workingDays, presentDays, payableDays] = [values.workingDays, values.presentDays, values.payableDays].map(Number)
        if ([workingDays, presentDays, payableDays].some(value => !Number.isFinite(value) || value < 0 || value > 31 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001)
          || !Number.isInteger(workingDays) || workingDays <= 0 || presentDays > workingDays || payableDays > workingDays) throw Error(`${row.employeeName}: enter a whole payroll divisor from 1 to 31 and present/payable days within it, with up to two decimals.`)
        return { ...row, month, workingDays, presentDays, payableDays, lopDays: Math.round((workingDays - payableDays) * 100) / 100,
          sourceType: 'Monthly', actualPresenceKnown: true, remarks: row.remarks || 'Reviewed monthly attendance.' }
      })
      if (reviewed.length) setDraft(reviewed)
    } catch (e) { setError(e instanceof Error ? e.message : 'Review the attendance values.') }
  }
  const apply = async () => {
    if (!draft || busy.current) return
    const requested = activeScope.current
    busy.current = true; setSaving(true); setError('')
    try {
      const result = await saveMonthlyAttendance(p.clientId, month, draft)
      if (activeScope.current !== requested) return
      if (!result.ok) throw Error(result.error || 'Save could not be confirmed. Refresh before retrying.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      const refreshed = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
      if (draft.some(row => !refreshed.some(saved => saved.employeeId === row.employeeId))) throw Error('Save response did not include every reviewed employee. Refresh attendance before retrying.')
      setRows(refreshed); setEdits({}); setDraft(null)
      p.onMessage(`${draft.length} employee monthly attendance rows saved.`)
    } catch (e) { if (activeScope.current === requested) setError(e instanceof Error ? e.message : 'Monthly attendance save could not be confirmed.') }
    finally { busy.current = false; if (activeScope.current !== 'unmounted') setSaving(false) }
  }
  const importFile = async (file: File) => {
    if (loading || busy.current || uploading || changes.length || draft) return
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
    if (downloading || loading || saving) return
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
    return <Input type="number" className="attendance-day-input" min={field === 'workingDays' ? 1 : 0} max={31} step={field === 'workingDays' ? 1 : 0.01} aria-label={`${row.employeeName} ${field}`} title={readOnlyReason(row) || undefined} disabled={loading || saving || uploading || !!readOnlyReason(row)}
      value={(edits[row.employeeId] || inputs(row))[field]} onChange={event => { const value = event.target.value; setEdits(current => ({ ...current, [row.employeeId]: { ...(current[row.employeeId] || inputs(row)), [field]: value, ...(field === 'presentDays' ? { payableDays: value } : {}) } })); setDraft(null) }} />
  }
  const toolbar = <div className="attendance-review-toolbar">
    <AttendancePayrollNavigation headerSlot={p.headerControlsSlot === 'attendance-review-page-controls' ? 'attendance-review-navigation-controls' : undefined} onNavigate={p.onPayrollNavigate} month={month} workLocationId={p.navigationLocationId} employeeIds={rows.map(row => row.employeeId)} busy={saving} canContinue={!loading && !!rows.length} hasUnsavedChanges={changes.length > 0 || !!draft} />
    <div className="attendance-review-controls">{p.clientControl}<label className="attendance-review-field attendance-review-month"><span><CalendarOutlined /> Payroll month</span><Input type="month" disabled={saving || uploading} value={month} onChange={event => setMonth(event.target.value)} /></label>
      <Button className="attendance-review-refresh" aria-label="Refresh review" title="Refresh review" icon={<ReloadOutlined />} disabled={saving || uploading || !!changes.length || !!draft} onClick={() => setRevision(value => value + 1)}>Refresh review</Button>{p.viewControls}
    </div>
    <div className="attendance-review-actions">
      {!p.viewControls && p.onOpenLocationGrid && <Button icon={<EnvironmentOutlined />} disabled={saving || !!changes.length || !!draft} onClick={p.onOpenLocationGrid}>Location-wise attendance</Button>}
      <Button icon={<DownloadOutlined />} loading={downloading} disabled={loading || saving || downloading || !!changes.length || !!draft || !rows.length} onClick={downloadTemplate}>Download template</Button>
      <label className={`attendance-file-action ant-btn ant-btn-default${loading || saving || uploading || changes.length || draft ? ' ant-btn-disabled' : ''}`}><input style={{ display: 'none' }} aria-label="Upload monthly attendance" type="file" accept=".xlsx,.csv" disabled={loading || saving || uploading || !!changes.length || !!draft} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file) }} /><UploadOutlined />{uploading ? 'Reading attendance…' : 'Upload & review'}</label>
      <Button icon={<CheckCircleOutlined />} data-testid="monthly-attendance-review" type="primary" disabled={loading || saving || !changes.length} onClick={review}>Review changes ({changes.length})</Button>
      <Button icon={<UndoOutlined />} disabled={saving || uploading || !Object.keys(edits).length} onClick={() => { setEdits({}); setDraft(null); setError('') }}>Cancel edits</Button></div></div>
  return <section className="card payroll-location-attendance monthly-attendance-inputs">
    <AttendanceApprovalNotice clientId={p.clientId} month={month} />
    {p.headerControlsSlot ? <PageHeaderPortal slot={p.headerControlsSlot}>{toolbar}</PageHeaderPortal> : toolbar}
    <div className="attendance-review-readiness"><strong>{rows.length} employees</strong><span>Monthly attendance</span><span className="attendance-review-edit-hint">Present fills Payable. Adjust for paid leave or weekly offs if needed; LOP is calculated.</span></div>
    {error && <Alert type="error" showIcon message={error} />}
    <DataTable rows={rows} fillHeight hideExport loading={loading} getRowId={row => row.employeeId} rowLabel="employees" emptyText={error ? 'Attendance could not be loaded. Review the message above.' : 'No employees belong to this attendance scope.'} columns={[
      { key: 'employeeName', label: 'Employee', width: 220, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>{row.employeeName}<small>{row.employeeCode}</small></> },
      { key: 'workLocationId', label: 'Location', width: 180, value: locationName },
      { key: 'salaryTemplate', label: 'Salary template', width: 260, value: row => metadata(row.employeeId)?.employeeTemplateName || metadata(row.employeeId)?.templateName, wrap: true },
      { key: 'workingDays', label: 'Payroll days', width: 130, render: row => dayCell(row, 'workingDays') },
      { key: 'presentDays', label: 'Present', width: 130, render: row => dayCell(row, 'presentDays') },
      { key: 'payableDays', label: 'Payable', width: 130, render: row => dayCell(row, 'payableDays') },
      { key: 'status', label: 'Status / next step', width: 280, wrap: true, value: row => metadata(row.employeeId)?.issue || (metadata(row.employeeId)?.lockedPayRunId ? `Saved payroll #${metadata(row.employeeId)?.lockedPayRunId}` : row.sourceType.trim().toLowerCase() === 'manuallocation' ? 'Edit dates in Location calendar' : row.presentDays == null || row.workingDays <= 0 ? 'Pending days' : 'Recorded'),
        render: row => metadata(row.employeeId)?.issue || <Tag color={row.presentDays == null || row.workingDays <= 0 ? 'gold' : undefined}>{metadata(row.employeeId)?.lockedPayRunId ? `Saved payroll #${metadata(row.employeeId)?.lockedPayRunId}` : row.sourceType.trim().toLowerCase() === 'manuallocation' ? 'Edit dates in Location calendar' : row.presentDays == null || row.workingDays <= 0 ? 'Pending days' : 'Recorded'}</Tag> },
    ]} />
    <Drawer title="Review monthly attendance" open={!!draft} width="min(820px,96vw)" onClose={() => { if (!saving) setDraft(null) }} closable={!saving} maskClosable={!saving}
      footer={<Space><Button icon={<CloseOutlined />} disabled={saving} onClick={() => setDraft(null)}>Close</Button><Button icon={<SaveOutlined />} data-testid="monthly-attendance-apply" type="primary" disabled={!draft || saving} loading={saving} onClick={() => void apply()}>Apply attendance ({draft?.length || 0})</Button></Space>}>
      <p>{month} · {draft?.length || 0} reviewed employee monthly totals.</p>{error && <Alert type="error" showIcon message={error} />}
      <DataTable rows={draft || []} getRowId={row => row.employeeId} hideExport columns={[{ key: 'employeeName', label: 'Employee' }, { key: 'employeeCode', label: 'Code' }, { key: 'workingDays', label: 'Payroll days' }, { key: 'presentDays', label: 'Present' }, { key: 'payableDays', label: 'Payable' }, { key: 'lopDays', label: 'LOP' }]} />
    </Drawer>
  </section>
}
