import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Drawer, Input, Space, Spin, Tag } from 'antd'
import { CalendarOutlined, CheckCircleOutlined, CloseOutlined, DownloadOutlined, EditOutlined, EnvironmentOutlined, ReloadOutlined, SaveOutlined, UndoOutlined, UploadOutlined } from '@ant-design/icons'
import SearchSelect from './SearchSelect'
import DataTable from './DataTable'
import ManualAttendanceManager from './ManualAttendanceManager'
import { usePayrollNativeState } from './agentic/PayrollAgenticBridge'
import AttendancePayrollNavigation, { type AttendancePayrollNavigate } from './AttendancePayrollNavigation'
import { useAuthSession } from './AuthGate'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { getPayrollLocationAttendance, savePayrollLocationAttendance, type LocationAttendanceContext, type LocationAttendanceRequest, type LocationAttendanceRow } from '../services/payrollLocationService'
import { buildLocationAttendanceWorkbook, payrollLocationOptions, readLocationAttendanceUpload } from '../utils/payrollLocationAttendance'
import { parseImportPreviewSheets } from '../utils/importPreview'
import { downloadXlsx } from '../utils/xlsx'
import type { AttendanceGroup } from '../types/payroll'
import type { ToastType } from './ToastProvider'
import { PageHeaderPortal } from './layout/AppPageHeader'
import './PayrollLocationFlow.css'
import { getWorkLocationsResult } from '../services/settingsService'

type Props = { clientId: number; group: AttendanceGroup; groupIds: number[]; policyBatchId: string; reviewMonth: string; initialLocationId: number; clientControl: ReactNode; onPayrollNavigate?: AttendancePayrollNavigate; onMessage: (message: string, type?: ToastType) => void }
const currentMonth = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` }
type DayField = 'payrollDays' | 'presentDays' | 'payableDays'
type DayInputs = Record<DayField, string>
const dayInputs = (row: LocationAttendanceRow): DayInputs => ({ payrollDays: String(row.payrollDays), presentDays: row.presentDays == null ? '' : String(row.presentDays), payableDays: row.payableDays == null ? '' : String(row.payableDays) })

export default function PayrollLocationAttendance(p: Props) {
  const session = useAuthSession()
  const [month, setMonth] = useState(p.reviewMonth || currentMonth())
  const [locationId, setLocationId] = useSessionPreference(`attendance.location:${session?.user.id}:${p.clientId}:${p.policyBatchId || p.groupIds.join(',')}`, 0)
  const [context, setContext] = useState<LocationAttendanceContext | null>(null)
  const [legacyApi, setLegacyApi] = useState(false)
  const [error, setError] = useState(''), [loading, setLoading] = useState(false), [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [draft, setDraft] = useState<LocationAttendanceRequest | null>(null)
  const [editing, setEditing] = useState(false)
  const [attendancePath, setAttendancePath] = useState<'main' | 'location'>('main')
  const [dayEdits, setDayEdits] = useState<Record<string, DayInputs>>({})
  usePayrollNativeState({ busy: saving, dirty: editing, locked: !!draft })
  const sequence = useRef(0), busy = useRef(false)
  const importSequence = useRef(0)
  const scope = JSON.stringify([p.clientId, month, p.policyBatchId, p.groupIds])
  const employeeScope = JSON.stringify([...p.group.employeeIds].sort((a, b) => a - b))
  const activeScope = useRef(scope)
  const [revision, setRevision] = useState(0)
  useEffect(() => { if (p.reviewMonth) setMonth(p.reviewMonth) }, [p.reviewMonth])
  useEffect(() => { if (p.initialLocationId > 0) setLocationId(p.initialLocationId) }, [p.initialLocationId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const id = ++sequence.current
    setLoading(true); setContext(null); setLegacyApi(false); setDraft(null); setError('')
    setEditing(false); setDayEdits({})
    void getPayrollLocationAttendance(p.clientId, month, p.policyBatchId, p.groupIds).then(result => {
      if (sequence.current !== id) return
      setLoading(false)
      if (result.ok && result.data) setContext(result.data)
      else if (result.status === 404 || result.status === 501) setLegacyApi(true)
      else setError(result.error || 'Location attendance is unavailable. Refresh before importing.')
    }).catch(() => {
      if (sequence.current !== id) return
      setLoading(false); setError('Location attendance could not be loaded. Refresh to try again.')
    })
    return () => { sequence.current += 1; activeScope.current = 'inactive' }
  }, [scope, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(null); setDayEdits({}); setEditing(false) }, [employeeScope])
  useEffect(() => () => { activeScope.current = 'unmounted' }, [])
  // The endpoint retains the whole policy for monthly completeness checks. The
  // review, download and upload must share the employee scope chosen in payroll.
  const employeeContext = useMemo(() => context && ({ ...context, rows: context.rows.filter(row => p.group.employeeIds.includes(row.employeeId)) }), [context, p.group.employeeIds])
  const mainCount = employeeContext?.rows.filter(row => !row.nativePart).length || 0
  const legacyCount = (employeeContext?.rows.length || 0) - mainCount
  const mainPath = mainCount > 0 && (!legacyCount || attendancePath === 'main')
  const scopedContext = useMemo(() => employeeContext && ({ ...employeeContext, rows: employeeContext.rows.filter(row => !mainCount || (mainPath ? !row.nativePart : row.nativePart)) }), [employeeContext, mainCount, mainPath])
  const options = useMemo(() => payrollLocationOptions(scopedContext), [scopedContext])
  const selectedLocation = options.some(option => option.value === locationId) ? locationId : 0
  activeScope.current = JSON.stringify([scope, employeeScope, selectedLocation, context?.version, revision, mainPath])
  const rows = scopedContext?.rows.filter(row => !selectedLocation || row.workLocationId === selectedLocation) || []
  const editableRows = rows.filter(row => !row.lockedPayRunId && !row.issue)
  const changedRows = rows.filter(row => dayEdits[row.key] && (Object.keys(dayEdits[row.key]) as DayField[]).some(field => dayEdits[row.key][field] !== dayInputs(row)[field]))
  const monthly = p.group.attendanceMode === 'Monthly' || scopedContext?.rows.some(row => row.nativePart)
  const importFile = async (file: File) => {
    if (!context?.storageAvailable || !scopedContext || busy.current) return
    const requested = activeScope.current, version = context.version, importId = ++importSequence.current
    setError('')
    try {
      const sheets = await parseImportPreviewSheets(file)
      const sheet = sheets.find(sheet => sheet.name === 'Attendance') || sheets[0]
      if (!sheet) throw Error('No attendance worksheet found.')
      const input = readLocationAttendanceUpload(sheet, scopedContext, selectedLocation)
      if (activeScope.current !== requested || context.version !== version || importSequence.current !== importId) return
      setDraft({ requestId: crypto.randomUUID().replaceAll('-', ''), clientId: p.clientId, month, policyBatchId: p.policyBatchId,
        groupIds: [...p.groupIds], workLocationId: selectedLocation, contextVersion: version, rows: input })
    } catch (e) { if (activeScope.current === requested && importSequence.current === importId) setError(e instanceof Error ? e.message : 'Unable to read this attendance template.') }
  }
  const apply = async () => {
    if (!draft || busy.current) return
    const requested = activeScope.current
    busy.current = true; setSaving(true)
    try {
      const result = await savePayrollLocationAttendance(draft)
      if (activeScope.current !== requested) return
      if (!result.ok || !result.data) throw Error(result.error || 'Save could not be confirmed. Retry this same review to check its receipt.')
      setContext(result.data.context); setDraft(null); setEditing(false); setDayEdits({})
      p.onMessage(`${result.data.savedParts} location rows saved; ${result.data.publishedEmployees} employee totals ready.${result.data.pendingEmployees ? ` ${result.data.pendingEmployees} employees still need another location.` : ''}`)
    } catch (e) { if (activeScope.current === requested) setError(e instanceof Error ? e.message : 'Attendance save could not be confirmed.') }
    finally { busy.current = false; setSaving(false) }
  }
  const reviewEdits = () => {
    if (!context?.storageAvailable || busy.current) return
    setError('')
    try {
      const input = changedRows.map(row => {
        if (row.lockedPayRunId || row.issue) throw Error(`${row.employeeName} (${row.employeeCode}): ${row.issue || `payroll #${row.lockedPayRunId} already covers this month.`}`)
        const values = dayEdits[row.key]
        if (Object.values(values).some(value => !value.trim())) throw Error(`${row.employeeName} (${row.employeeCode}): enter payroll, present and payable days. Enter 0 when intended.`)
        const [payrollDays, presentDays, payableDays] = [values.payrollDays, values.presentDays, values.payableDays].map(Number)
        if ([payrollDays, presentDays, payableDays].some(value => !Number.isFinite(value) || value < 0 || Math.abs(value * 10000 - Math.round(value * 10000)) > 0.000001)
          || !Number.isInteger(payrollDays) || payrollDays < 1 || payrollDays > 31 || presentDays > payrollDays || payableDays > payrollDays) throw Error(`${row.employeeName} (${row.employeeCode}): payroll days must be a whole number from 1 to 31; present and payable days must be between 0 and payroll days, with up to four decimals.`)
        return { key: row.key, employeeId: row.employeeId, workLocationId: row.workLocationId, payrollDays, presentDays, payableDays, inputVersion: row.inputVersion }
      })
      if (!input.length) return
      setDraft({ requestId: crypto.randomUUID().replaceAll('-', ''), clientId: p.clientId, month, policyBatchId: p.policyBatchId, groupIds: [...p.groupIds], workLocationId: selectedLocation, contextVersion: context.version, rows: input })
    } catch (e) { setError(e instanceof Error ? e.message : 'Review attendance values before saving.') }
  }
  const renderDays = (row: LocationAttendanceRow, field: DayField) => editing && context?.storageAvailable && !row.lockedPayRunId && !row.issue
    ? <Input type="number" className="attendance-day-input" aria-label={`${row.employeeName} (${row.employeeCode}) ${field === 'payrollDays' ? 'payroll' : field === 'presentDays' ? 'present' : 'payable'} days`} min={field === 'payrollDays' ? 1 : 0} step={field === 'payrollDays' ? 1 : 0.0001} disabled={saving} value={(dayEdits[row.key] || dayInputs(row))[field]} onChange={event => { const value = event.target.value; setDayEdits(current => ({ ...current, [row.key]: { ...(current[row.key] || dayInputs(row)), [field]: value } })); setDraft(null) }} />
    : row[field] ?? <span className="attendance-pending-value">Pending</span>
  const controls = <>{p.clientControl}{mainCount > 0 && legacyCount > 0 && <label className="attendance-review-field attendance-review-location"><span>Attendance inputs</span><SearchSelect testId="attendance-input-path" value={mainPath ? 'main' : 'location'} disabled={loading || saving} options={[{ value: 'main', label: `Employee attendance (${mainCount} employees)` }, { value: 'location', label: `Reviewed location inputs (${legacyCount} parts)` }]} onChange={value => { setAttendancePath(value as 'main' | 'location'); setDraft(null); setDayEdits({}); setEditing(false) }} /></label>}<label className="attendance-review-field attendance-review-location"><span><EnvironmentOutlined /> Location</span><SearchSelect value={selectedLocation} disabled={loading || saving || !context} options={options} onChange={value => { setLocationId(Number(value)); setDraft(null); setDayEdits({}); setEditing(false) }} /></label></>
  if (legacyApi) return <ManualAttendanceManager clientId={p.clientId} group={p.group} reviewMonth={month} onReviewMonthChange={setMonth} clientControl={p.clientControl} headerControlsSlot="attendance-review-page-controls" onPayrollNavigate={p.onPayrollNavigate} navigationLocationId={p.initialLocationId} onMessage={p.onMessage} />
  if (context && mainPath) return <ManualAttendanceManager clientId={p.clientId} group={{ ...p.group, workLocationId: selectedLocation, employeeIds: rows.map(row => row.employeeId) }} locationGridEmployeeIds={scopedContext?.rows.map(row => row.employeeId)} locationGridClientControl={p.clientControl} monthlyInputRows={rows} reviewMonth={month} onReviewMonthChange={setMonth} clientControl={controls} headerControlsSlot="attendance-review-page-controls" onPayrollNavigate={p.onPayrollNavigate} navigationLocationId={selectedLocation} onMessage={p.onMessage} />
  if (context && (!monthly || !context.storageAvailable && !scopedContext?.rows.some(row => row.nativePart))) return <ManualAttendanceManager clientId={p.clientId} group={{ ...p.group, workLocationId: selectedLocation,
    employeeIds: rows.map(row => row.employeeId) }} reviewMonth={month} onReviewMonthChange={setMonth} clientControl={controls} headerControlsSlot="attendance-review-page-controls" onPayrollNavigate={p.onPayrollNavigate} navigationLocationId={selectedLocation} onMessage={p.onMessage} />
  return <section className="card payroll-location-attendance">
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">
      <div aria-disabled={saving} style={{ display: 'contents', ...(saving ? { pointerEvents: 'none' as const } : {}) }}>{controls}</div><label className="attendance-review-field attendance-review-month"><span><CalendarOutlined /> Payroll month</span><Input type="month" value={month} disabled={saving} onChange={e => { setMonth(e.target.value); setDraft(null) }} /></label>
      <div className="attendance-review-actions">
      <AttendancePayrollNavigation headerSlot="attendance-review-navigation-controls" onNavigate={p.onPayrollNavigate} month={month} workLocationId={selectedLocation} employeeIds={[...new Set(rows.map(row => row.employeeId))]} busy={saving} canContinue={!!context && !loading && !!rows.length} hasUnsavedChanges={!!draft || changedRows.length > 0} />
      <Button aria-label="Download template" icon={<DownloadOutlined />} loading={downloading} disabled={!context || loading || saving || downloading || !rows.length} onClick={async () => {
        const downloadScope = activeScope.current
        setDownloading(true)
        try {
          const locations = await getWorkLocationsResult()
          if (activeScope.current !== downloadScope) return
          if (!locations.ok) throw Error(locations.error || 'Unable to read work location states. Please retry the download.')
          downloadXlsx(`location-attendance-${month}-${selectedLocation || 'all'}.xlsx`, buildLocationAttendanceWorkbook(scopedContext!, selectedLocation, locations.data))
        }
        catch (e) { if (activeScope.current === downloadScope) setError(e instanceof Error ? e.message : 'Unable to download template.') }
        finally { setDownloading(false) }
      }}>Download template</Button>
      <label title={!context?.storageAvailable ? 'Attendance saving is unavailable. See the warning below.' : undefined} className={`attendance-file-action ant-btn ant-btn-default${!context?.storageAvailable || loading || saving ? ' ant-btn-disabled' : ''}`}><input style={{ display: 'none' }} aria-label="Upload location attendance" type="file" accept=".xlsx,.csv" disabled={!context?.storageAvailable || loading || saving} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f) }} /><UploadOutlined />Upload &amp; review</label>
      {editing ? <><Button icon={<UndoOutlined />} disabled={saving} onClick={() => { setEditing(false); setDayEdits({}); setDraft(null) }}>Cancel edits</Button><Button icon={<CheckCircleOutlined />} data-testid="attendance-review-changes" type="primary" disabled={saving || !changedRows.length} onClick={reviewEdits}>Review changes ({changedRows.length})</Button></> : <Button data-testid="attendance-edit" icon={<EditOutlined />} disabled={!context?.storageAvailable || loading || saving || !editableRows.length} title={!context?.storageAvailable ? 'Attendance saving is unavailable. See the warning below.' : !editableRows.length ? 'Resolve the row issues below before editing attendance.' : 'Enter days directly in the table'} onClick={() => setEditing(true)}>Edit attendance</Button>}
      <Button aria-label="Refresh location attendance" icon={<ReloadOutlined />} disabled={saving} onClick={() => setRevision(v => v + 1)} />
      </div>
    </div></PageHeaderPortal>
    <div className="attendance-review-readiness"><strong>{new Set(rows.map(row => row.employeeId)).size} employees</strong><span>{rows.length} location parts</span><Tag color="green">{rows.filter(row => row.recorded && !row.issue && !row.lockedPayRunId).length} ready parts</Tag>{rows.some(row => row.issue) && <Tag color="orange">{rows.filter(row => row.issue).length} need review</Tag>}{rows.some(row => row.lockedPayRunId) && <Tag>{rows.filter(row => row.lockedPayRunId).length} payroll locked</Tag>}<span className="attendance-review-edit-hint">{loading ? 'Loading the selected attendance scope...' : !context?.storageAvailable ? 'Read-only review · database setup required to save.' : !editableRows.length ? 'Review the row issues below before editing.' : editing ? 'Edit days, then review changes before saving.' : 'Edit attendance in the table, or download and upload the template.'}</span></div>
    {error && <Alert type="error" showIcon message={error} />}
    {context && !context.storageAvailable && <Alert type="warning" showIcon message="Database setup required to save attendance" description={<><span>You can review or download rows. Editing and upload will become available after location attendance storage is added to this API's database.</span><details className="attendance-database-details"><summary>Database details</summary>The additive location attendance migration has not been applied. Refresh this review after the database is updated.</details></>} />}
    {rows.some(row => row.nativePart) && <Alert type="info" showIcon message="Each location keeps its wages and days. Employee monthly totals become ready after every location part is recorded." />}
    {loading ? <div className="attendance-review-loading"><Spin tip="Loading attendance..." /></div> : <DataTable rows={rows} fillHeight loading={loading} getRowId={row => row.key} hideExport rowLabel="location parts" emptyText={error ? 'Attendance could not be loaded. See the message above.' : 'No employees belong to this attendance scope and location.'} columns={[
      { key: 'employeeName', label: 'Employee', width: 220, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>{row.employeeName}<small>{row.employeeCode}</small></> },
      { key: 'workLocationName', label: 'Location', width: 180, wrap: true }, { key: 'templateName', label: 'Salary template', width: 260, wrap: true, value: row => row.employeeTemplateName || row.templateName, render: row => <><span>{row.employeeTemplateName || row.templateName}</span>{row.nativePart && row.employeeTemplateId && row.employeeTemplateId !== row.templateId && <small className="attendance-source-template">Saved location calculation: {row.templateName}</small>}</> },
      { key: 'payrollDays', label: 'Payroll days', width: 130, render: row => renderDays(row, 'payrollDays') }, { key: 'presentDays', label: 'Present', width: 130, value: row => row.presentDays ?? 'Pending', render: row => renderDays(row, 'presentDays') },
      { key: 'payableDays', label: 'Payable', width: 130, value: row => row.payableDays ?? 'Pending', render: row => renderDays(row, 'payableDays') },
      { key: 'status', label: 'Status / next step', width: 300, wrap: true, value: row => row.lockedPayRunId ? `Saved payroll #${row.lockedPayRunId}` : row.issue || (row.recorded ? 'Recorded' : 'Pending'), render: row => row.lockedPayRunId ? <Tag>Saved payroll #{row.lockedPayRunId}</Tag> : row.issue ? <span className="attendance-row-issue">{row.issue}</span> : <Tag color={row.recorded ? 'green' : 'gold'}>{row.recorded ? 'Recorded' : 'Pending days'}</Tag> },
    ]} />}
    <Drawer title="Review location attendance" open={!!draft} onClose={() => { if (!saving) setDraft(null) }} width="min(820px,96vw)" maskClosable={!saving} closable={!saving}
      footer={<Space><Button icon={<CloseOutlined />} disabled={saving} onClick={() => setDraft(null)}>Close</Button><Button icon={<SaveOutlined />} data-testid="attendance-apply" disabled={!draft || saving} type="primary" loading={saving} onClick={() => void apply()}>Apply attendance ({draft?.rows.length || 0})</Button></Space>}>
      <p>{month} · {draft?.rows.length || 0} reviewed location rows. Salary templates and saved payroll are retained.</p>
      {error && <Alert type="error" showIcon message={error} />}
      <DataTable rows={draft?.rows || []} getRowId={row => row.key} exportDisabled columns={[
        { key: 'employeeId', label: 'Employee', value: row => context?.rows.find(r => r.key === row.key)?.employeeCode },
        { key: 'workLocationId', label: 'Location', value: row => context?.rows.find(r => r.key === row.key)?.workLocationName },
        { key: 'payrollDays', label: 'Payroll days' }, { key: 'presentDays', label: 'Present' }, { key: 'payableDays', label: 'Payable' },
      ]} />
    </Drawer>
  </section>
}
