import { calculateReviewShift, resolveAttendanceShift, manualHalfDayAttendance, manualHalfDayStatus, hasExplicitAttendancePolicy } from '../shared/attendanceShift'
import { hasReviewedExtraPaidUnits, monthlyAttendanceHasIssue } from '../utils/reviewedExtraPaidUnits'
import { usePayrollNativeTool, usePayrollNativeState } from './agentic/PayrollAgenticBridge'
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { CalendarOutlined, CheckOutlined, CheckSquareOutlined, ClearOutlined, DownloadOutlined, EnvironmentOutlined, ReloadOutlined, SaveOutlined, SearchOutlined, SelectOutlined, TableOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Input, Space, Typography } from 'antd'
import type { AttendanceBatchJobStatus, AttendanceGroup, AttendanceReviewContext, Drop, EmployeeDailyAttendance, EmployeeMonthlyAttendance, LeaveAttendancePreferences, LeaveType } from '../types/payroll'
import { getAttendanceReviewContextResult, getDailyAttendanceBatchJob, getDailyAttendanceGridResult, getLeaveTypesResult, getMonthlyAttendanceResult, saveMonthlyAttendance, startDailyAttendanceBatchJob } from '../services/leaveAttendanceService'
import { prepareMonthlyAttendanceImport } from '../utils/monthlyAttendanceImport'
import { getDropdownsResult, getWorkLocationsResult } from '../services/settingsService'
import BulkUploadProgressModal, { type BulkUploadState } from './BulkUploadProgressModal'
import SearchSelect from './SearchSelect'
import type { ToastType } from './ToastProvider'
import AttendanceApprovalNotice from './AttendanceApprovalNotice'
import { PageHeaderPortal } from './layout/AppPageHeader'
import AttendancePayrollNavigation, { type AttendancePayrollNavigate } from './AttendancePayrollNavigation'
import MonthlyAttendanceInputs from './MonthlyAttendanceInputs'
import type { LocationAttendanceRow } from '../services/payrollLocationService'
import ManualLocationAttendanceGrid from './ManualLocationAttendanceGrid'
import { getManualLocationAttendance, type ManualLocationContext } from '../services/manualLocationAttendanceService'
import AttendanceCalendarGrid from './AttendanceCalendarGrid'
import { attendanceCellSelectionKey, planAttendancePaste, selectAttendanceCell } from '../utils/attendanceCellSelection'
import { locationAttendanceCalendar } from '../utils/locationAttendanceCalendar'

type AttendanceViewState = { dirty: boolean; busy: boolean }
type AttendanceView = 'monthly' | 'calendar' | 'locations'
type Props = { clientId: number; group?: AttendanceGroup | null; reviewMonth?: string; onReviewMonthChange?: (month: string) => void; onMessage: (message: string, type?: ToastType) => void; clientControl?: ReactNode; locationGridClientControl?: ReactNode; locationGridEmployeeIds?: number[]; headerControlsSlot?: string; onPayrollNavigate?: AttendancePayrollNavigate; navigationLocationId?: number; monthlyInputRows?: LocationAttendanceRow[]; viewControls?: ReactNode; onViewStateChange?: (state: AttendanceViewState) => void }
type DailyStatus = string
type ReviewStatus = 'Ready' | 'Missing attendance' | 'Check values'
type GridEdit = { employeeId: number; date: string } | null
type CellSelectionMode = 'all' | number | null
type CellSelectionAnchor = { employeeId: number; date: string } | null
type BulkScope = 'all' | 'cycle' | 'weekends' | 'saturday' | 'sunday' | 'date'
type RowPatch = Partial<Pick<EmployeeDailyAttendance, 'checkInTime' | 'checkOutTime' | 'payableValue'>>
type WorkWeekConfig = { workingDays: number[]; offSaturdays: number[] }
type AttendanceSaveProgress = { open: boolean; state: BulkUploadState; percent: number; summary: AttendanceBatchJobStatus }

const fallbackContext: AttendanceReviewContext = {
  settings: { id: 0, clientId: 0, checkInTime: '09:00:00', checkOutTime: '18:00:00', workingHoursCalculation: 'First check-in and last check-out', minimumHoursForHalfDay: 4, minimumHoursForFullDay: 8, maximumHoursAllowedForFullDay: 12, allowRegularizationRequests: true, regularizationWindow: 'Anytime', pastDaysAllowed: 7, restrictRegularizationRequestsPerMonth: false, maxRegularizationRequestsPerMonth: 3 },
  schedule: { workWeek: '', salaryDays: 'Actual days', fixedDays: '30', payDay: 'Last working day', firstPayPeriod: '' },
  preferences: { id: 0, clientId: 0, workLocationId: null, workLocationName: 'All locations', workWeek: '', attendanceCycleStartDay: 1, attendanceCycleEndDay: 25, payrollReportGenerationDay: 28, includeLeaveEncashmentInPayRun: false, leaveEncashmentSalaryComponentId: null },
  holidays: [],
  leaveBalances: []
}

const bulkScopeOptions = [
  { value: 'all', label: 'All visible dates' },
  { value: 'cycle', label: 'Attendance cycle' },
  { value: 'weekends', label: 'Sat + Sun' },
  { value: 'saturday', label: 'Saturdays' },
  { value: 'sunday', label: 'Sundays' },
  { value: 'date', label: 'Selected date' }
]

const currentMonth = () => new Date().toISOString().slice(0, 7)
const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms))
const toNumber = (value: number | string | undefined | null) => Number.isFinite(Number(value)) ? Number(value) : 0
const isoDate = (value: string) => value.slice(0, 10)
const attendanceCellKey = (employeeId: number, date: string) => attendanceCellSelectionKey(String(employeeId), date)
const attendanceCellFromKey = (key: string) => {
  const [employeeId, date] = key.split('|')
  return { employeeId: Number(employeeId), date }
}
const unique = (items: string[]) => Array.from(new Set(items.map(item => item.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
const monthStartDate = (month: string) => {
  const [year, monthNumber] = month.split('-').map(Number)
  return new Date(year, monthNumber - 1, 1)
}
const addMonths = (date: Date, months: number) => new Date(date.getFullYear(), date.getMonth() + months, 1)
const ymd = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const clampDay = (date: Date, day: number) => Math.min(Math.max(1, day || 1), new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate())
const cycleRangeFor = (month: string, startDay: number, endDay: number) => {
  const endMonth = monthStartDate(month)
  const startMonth = startDay > 1 ? addMonths(endMonth, -1) : endMonth
  const start = new Date(startMonth.getFullYear(), startMonth.getMonth(), clampDay(startMonth, startDay))
  const end = new Date(endMonth.getFullYear(), endMonth.getMonth(), clampDay(endMonth, endDay))
  return { start: ymd(start), end: ymd(end) }
}
const dateRangeDates = (start: string, end: string) => {
  const rows: string[] = []
  const current = new Date(`${start}T00:00:00`), last = new Date(`${end}T00:00:00`)
  while (current <= last) {
    rows.push(ymd(current))
    current.setDate(current.getDate() + 1)
  }
  return rows
}
const monthsInRange = (start: string, end: string) => unique(dateRangeDates(start, end).map(date => date.slice(0, 7)))
const rangeLabel = (start: string, end: string) => `${new Date(`${start}T00:00:00`).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })} - ${new Date(`${end}T00:00:00`).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })}`
const attendanceSaveStatus = (clientId: number, month: string, totalRows = 0, stage = 'Preparing'): AttendanceBatchJobStatus => ({ jobId: '', clientId, month, state: 'Queued', stage, totalRows, completedRows: 0, savedRows: 0, errors: [] })
const attendanceSavePercent = (job: AttendanceBatchJobStatus) => job.state === 'Completed'
  ? 100
  : job.totalRows > 0
    ? Math.max(5, Math.min(99, Math.round((job.completedRows / job.totalRows) * 100)))
    : job.state === 'Processing' ? 10 : 5
const csvEscape = (value: unknown) => {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const parseCsv = (text: string) => {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 1 } else quoted = !quoted
    } else if (char === ',' && !quoted) { row.push(cell); cell = '' }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell); if (row.some(value => value.trim())) rows.push(row); row = []; cell = ''
    } else cell += char
  }
  row.push(cell)
  if (row.some(value => value.trim())) rows.push(row)
  return rows
}

const cleanTime = (value?: string | null) => {
  if (!value) return ''
  const [hour, minute] = String(value).split(':')
  return hour && minute ? `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}` : ''
}
const apiTime = (value?: string | null) => {
  const time = cleanTime(value)
  return time ? `${time}:00` : null
}
const hoursBetween = (checkIn?: string | null, checkOut?: string | null) => {
  const start = cleanTime(checkIn), end = cleanTime(checkOut)
  if (!start || !end) return 0
  const [sh, sm] = start.split(':').map(Number), [eh, em] = end.split(':').map(Number)
  let minutes = (eh * 60 + em) - (sh * 60 + sm)
  if (minutes < 0) minutes += 1440
  return Math.round((minutes / 60) * 100) / 100
}
const parseWorkWeekConfig = (value: string, drops: Drop[]) => {
  const row = drops.find(item => item.type === 'Work Week' && item.isActive && item.value === value && item.configJson)
  if (!row?.configJson) return null
  try {
    const parsed = JSON.parse(row.configJson) as WorkWeekConfig
    const workingDays = Array.from(new Set((parsed.workingDays ?? []).map(Number).filter(day => day >= 0 && day <= 6)))
    const offSaturdays = Array.from(new Set((parsed.offSaturdays ?? []).map(Number).filter(day => day >= 1 && day <= 5)))
    return workingDays.length ? { workingDays, offSaturdays } : null
  } catch {
    return null
  }
}
const isWorkingDateFor = (workWeek: string, date: string, config?: WorkWeekConfig | null) => {
  const current = new Date(`${date}T00:00:00`)
  const day = current.getDay()
  if (config) {
    if (!config.workingDays.includes(day)) return false
    if (day === 6) {
      const saturdayNumber = Math.ceil(current.getDate() / 7)
      return !config.offSaturdays.includes(saturdayNumber)
    }
    return true
  }
  const text = workWeek.toLowerCase()
  if (!text.trim()) return true
  if (text.includes('no fixed')) return true
  if (text.includes('all')) return true
  if (text.includes('friday-saturday') || text.includes('friday saturday')) return ![5, 6].includes(day)
  if (text.includes('friday off')) return day !== 5
  if (text.includes('saturday-sunday') || text.includes('saturday sunday')) return ![0, 6].includes(day)
  if (day === 0) return false
  if (day !== 6) return day >= 1 && day <= 5
  const saturdayNumber = Math.ceil(current.getDate() / 7)
  if (text.includes('second & fourth') || text.includes('alternate saturday')) return ![2, 4].includes(saturdayNumber)
  if (text.includes('2nd/4th') || text.includes('2nd and 4th')) return ![2, 4].includes(saturdayNumber)
  if (text.includes('second saturday')) return saturdayNumber !== 2
  if (text.includes('2nd saturday') || text.includes('only 2nd')) return saturdayNumber !== 2
  return text.includes('saturday')
}
const isDateInCycle = (date: string, preferences: LeaveAttendancePreferences) => {
  const day = Number(date.slice(8, 10))
  const start = preferences.attendanceCycleStartDay || 1
  const end = preferences.attendanceCycleEndDay || 31
  return start <= end ? day >= start && day <= end : day >= start || day <= end
}

const reviewStatus = (row: EmployeeMonthlyAttendance): ReviewStatus => {
  if (hasReviewedExtraPaidUnits(row)) return monthlyAttendanceHasIssue(row) ? 'Check values' : 'Ready'
  if (row.presentDays === null || row.presentDays === undefined) return 'Missing attendance'
  const workingDays = toNumber(row.workingDays), presentDays = toNumber(row.presentDays), payableDays = toNumber(row.payableDays), lopDays = toNumber(row.lopDays)
  if (workingDays <= 0 && presentDays <= 0 && payableDays <= 0) return 'Missing attendance'
  if (payableDays < 0 || presentDays < 0 || lopDays < 0 || payableDays > workingDays || presentDays > workingDays) return 'Check values'
  if (Math.abs((payableDays + lopDays) - workingDays) > 0.01) return 'Check values'
  return 'Ready'
}

export default function ManualAttendanceManager(props: Props) {
  const assistant = usePayrollNativeTool()
  const defaultView = assistant?.attendanceView === 'Location calendar' ? 'locations' : assistant?.attendanceView === 'Date calendar' ? 'calendar' : assistant?.attendanceView === 'Monthly inputs' && props.monthlyInputRows ? 'monthly' : props.monthlyInputRows && props.group?.attendanceMode === 'Monthly' ? 'monthly' : 'calendar'
  const [mode, setMode] = useState<AttendanceView>(defaultView)
  const [viewState, setViewState] = useState<AttendanceViewState>({ dirty: false, busy: false })
  usePayrollNativeState(viewState)
  const viewStateRef = useRef(viewState), modeRef = useRef(mode)
  modeRef.current = mode
  const [initialContext, setInitialContext] = useState<ManualLocationContext | null>(null)
  const month = props.reviewMonth || currentMonth()
  const viewScope = `${props.clientId}:${month}`
  const viewScopeRef = useRef(viewScope); viewScopeRef.current = viewScope
  const choice = useRef(false)
  const onViewStateChange = useCallback((next: AttendanceViewState) => {
    if (modeRef.current !== mode || viewScopeRef.current !== viewScope) return
    viewStateRef.current = next
    setViewState(current => current.dirty === next.dirty && current.busy === next.busy ? current : next)
  }, [mode, viewScope])
  useEffect(() => {
    let active = true; choice.current = false; setMode(defaultView); setInitialContext(null)
    viewStateRef.current = { dirty: false, busy: false }; setViewState(viewStateRef.current)
    void getManualLocationAttendance(props.clientId, month).then(result => {
      if (!active || choice.current || viewStateRef.current.dirty || viewStateRef.current.busy || !result.ok) return
      setInitialContext(result.data)
      if (!assistant?.attendanceView && (result.data.hasLocationRules || result.data.document.rows.length > 0)) setMode('locations')
    })
    return () => { active = false }
  }, [props.clientId, month, defaultView])
  const selectView = (next: AttendanceView) => {
    if (next === mode || viewStateRef.current.dirty || viewStateRef.current.busy || next === 'monthly' && !props.monthlyInputRows) return
    choice.current = true
    // Re-entering location attendance must load the latest saved monthly inputs.
    setInitialContext(null)
    viewStateRef.current = { dirty: false, busy: false }; setViewState(viewStateRef.current)
    setMode(next)
  }
  const viewControls = <div className="attendance-views">
    <div className="attendance-view-tabs" role="tablist" aria-label="Attendance views"><span>Views</span>
      <Button role="tab" aria-selected={mode === 'monthly'} icon={<TableOutlined />} disabled={viewState.dirty || viewState.busy || !props.monthlyInputRows} onClick={() => selectView('monthly')}>Monthly inputs</Button>
      <Button role="tab" aria-selected={mode === 'calendar'} icon={<CalendarOutlined />} disabled={viewState.dirty || viewState.busy} onClick={() => selectView('calendar')}>Date calendar</Button>
      <Button role="tab" aria-selected={mode === 'locations'} icon={<EnvironmentOutlined />} disabled={viewState.dirty || viewState.busy} onClick={() => selectView('locations')}>Location calendar</Button>
    </div>
    {(viewState.dirty || viewState.busy) && <small role="status">{viewState.busy ? 'Finish the current upload or save before changing view.' : 'Save or cancel the current edits/review before changing view.'}</small>}
  </div>
  const shared = { ...props, viewControls, onViewStateChange }
  if (mode === 'locations') return <ManualLocationAttendanceGrid {...shared} clientControl={props.locationGridClientControl ?? props.clientControl} employeeIds={props.locationGridEmployeeIds ?? props.group?.employeeIds} initialContext={initialContext} onBack={() => selectView(defaultView)} />
  if (mode === 'monthly' && props.monthlyInputRows) return <MonthlyAttendanceInputs {...shared} metadata={props.monthlyInputRows} navigationLocationId={props.navigationLocationId || 0} onOpenLocationGrid={() => selectView('locations')} />
  return <AttendanceCalendar {...shared} onOpenLocationGrid={() => selectView('locations')} />
}

function AttendanceCalendar({ clientId, group = null, reviewMonth = '', onReviewMonthChange, onMessage, clientControl, headerControlsSlot, onPayrollNavigate, navigationLocationId = 0, onOpenLocationGrid, viewControls, onViewStateChange }: Props & { onOpenLocationGrid: () => void }) {
  const [month, setMonth] = useState(reviewMonth || currentMonth())
  useEffect(() => { onReviewMonthChange?.(month) }, [month, onReviewMonthChange])
  const [monthlyRows, setMonthlyRows] = useState<EmployeeMonthlyAttendance[]>([])
  const [allDailyRows, setAllDailyRows] = useState<EmployeeDailyAttendance[]>([])
  const locationEmployees = useMemo(() => new Set(allDailyRows.filter(row => row.locationSource).map(row => row.employeeId)), [allDailyRows])
  const locationReviewEmployees = useMemo(() => new Set(allDailyRows.filter(row => row.locationSource?.reviewRequired).map(row => row.employeeId)), [allDailyRows])
  const calendarReviewStatus = (row: EmployeeMonthlyAttendance): ReviewStatus => locationReviewEmployees.has(row.employeeId) ? 'Check values' : reviewStatus(row)
  const [calendarError, setCalendarError] = useState('')
  const [leaveTypes, setLeaveTypes] = useState<LeaveType[]>([])
  const [dropdowns, setDropdowns] = useState<Drop[]>([])
  const [reviewContext, setReviewContext] = useState<AttendanceReviewContext>(fallbackContext)
  const [query, setQuery] = useState('')
  const [departmentFilter, setDepartmentFilter] = useState('')
  const [reviewFilter, setReviewFilter] = useState<ReviewStatus | ''>('')
  const [gridEdit, setGridEdit] = useState<GridEdit>(null)
  const [bulkStatus, setBulkStatus] = useState<DailyStatus>('Present')
  const [bulkScope, setBulkScope] = useState<BulkScope>('all')
  const [bulkDate, setBulkDate] = useState(`${currentMonth()}-01`)
  const [dirtyCellKeys, setDirtyCellKeys] = useState<Set<string>>(new Set())
  const [selectedCellKeys, setSelectedCellKeys] = useState<Set<string>>(new Set())
  const [cellSelectionMode, setCellSelectionMode] = useState<CellSelectionMode>(null)
  const [cellSelectionAnchor, setCellSelectionAnchor] = useState<CellSelectionAnchor>(null)
  const [loadingMonthly, setLoadingMonthly] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const writeDisabled = saving || uploading || loadingMonthly || !!calendarError
  useEffect(() => { onViewStateChange?.({ dirty: dirtyCellKeys.size > 0, busy: saving || uploading }) }, [dirtyCellKeys.size, saving, uploading, onViewStateChange])
  const [saveProgress, setSaveProgress] = useState<AttendanceSaveProgress>({ open: false, state: 'uploading', percent: 0, summary: attendanceSaveStatus(clientId, reviewMonth || currentMonth()) })
  const activeScope = useRef({ clientId, month, groupId: group?.id ?? 0 })
  const calendarScope = JSON.stringify([clientId, month, group?.id ?? 0, group?.workLocationId ?? 0, group?.employeeIds || []])
  const calendarScopeRef = useRef(calendarScope), monthlyLoadSequence = useRef(0)
  calendarScopeRef.current = calendarScope
  useEffect(() => { setUploading(false) }, [calendarScope])
  // Invalidate late requests on unmount without poisoning the current scope:
  // React StrictMode replays this cleanup before starting the next live load.
  useEffect(() => () => { monthlyLoadSequence.current += 1 }, [])

  useEffect(() => {
    activeScope.current = { clientId, month, groupId: group?.id ?? 0 }
  }, [clientId, month, group?.id])

  useEffect(() => {
    if (reviewMonth && /^\d{4}-\d{2}$/.test(reviewMonth)) setMonth(reviewMonth)
  }, [reviewMonth])

  const settings = reviewContext.settings
  const preferences = reviewContext.preferences
  const groupEmployeeKey = useMemo(() => (group?.employeeIds ?? []).join(','), [group?.employeeIds])
  const cycleSettings = group
    ? { workLocationId: group.workLocationId, workWeek: group.workWeek, attendanceCycleStartDay: group.attendanceCycleStartDay, attendanceCycleEndDay: group.attendanceCycleEndDay, payrollReportGenerationDay: group.payrollReportGenerationDay }
    : preferences
  const activeLeaveTypes = useMemo(() => leaveTypes.filter((leaveType) => leaveType.isActive), [leaveTypes])
  const leaveTypeByCode = useMemo(() => new Map(activeLeaveTypes.map((leaveType) => [leaveType.code.toLowerCase(), leaveType])), [activeLeaveTypes])
  const statusChoices = useMemo(() => [
    { value: 'Present', label: 'P - Present' },
    ...(settings.rules?.allowManualHalfDay ? [{ value: manualHalfDayStatus, label: 'P.5 - Half Day' }] : []),
    { value: 'A', label: 'A - Absent' },
    { value: 'WO', label: 'WO - Weekly Off' },
    { value: 'H', label: 'H - Holiday' },
    ...activeLeaveTypes.map((leaveType) => ({ value: leaveType.code, label: `${leaveType.code} - ${leaveType.name}` }))
  ], [activeLeaveTypes, settings.rules?.allowManualHalfDay])
  const statusOptions = statusChoices
  useEffect(() => {
    if (!settings.rules?.allowManualHalfDay && bulkStatus === manualHalfDayStatus) setBulkStatus('Present')
  }, [settings.rules?.allowManualHalfDay, bulkStatus])
  const cycleRange = useMemo(() => cycleRangeFor(month, cycleSettings.attendanceCycleStartDay, cycleSettings.attendanceCycleEndDay), [month, cycleSettings.attendanceCycleStartDay, cycleSettings.attendanceCycleEndDay])
  const monthDays = useMemo(() => dateRangeDates(cycleRange.start, cycleRange.end), [cycleRange.start, cycleRange.end])
  const cycleRangeDisplay = useMemo(() => rangeLabel(cycleRange.start, cycleRange.end), [cycleRange.start, cycleRange.end])
  const selectedBulkDate = monthDays.includes(bulkDate) ? bulkDate : monthDays[0]
  const workWeekConfigMap = useMemo(() => new Map(dropdowns.filter(item => item.type === 'Work Week' && item.isActive && item.configJson).map(item => [item.value, parseWorkWeekConfig(item.value, dropdowns)])), [dropdowns])
  const bulkDates = useMemo(() => monthDays.filter((date) => {
    const day = new Date(`${date}T00:00:00`).getDay()
    if (bulkScope === 'cycle') return true
    if (bulkScope === 'weekends') return day === 0 || day === 6
    if (bulkScope === 'saturday') return day === 6
    if (bulkScope === 'sunday') return day === 0
    if (bulkScope === 'date') return date === selectedBulkDate
    return true
  }), [monthDays, bulkScope, selectedBulkDate])
  const guardedBulkDates = bulkDates
  const guardedRowDates = monthDays
  const departments = useMemo(() => unique(monthlyRows.map((row) => row.department)), [monthlyRows])
  const filteredRows = useMemo(() => monthlyRows.filter((row) => {
    const text = `${row.employeeName} ${row.employeeCode} ${row.department}`.toLowerCase()
    return (!query || text.includes(query.toLowerCase())) && (!departmentFilter || row.department === departmentFilter) && (!reviewFilter || calendarReviewStatus(row) === reviewFilter)
  }), [monthlyRows, query, departmentFilter, reviewFilter, locationReviewEmployees])
  const dailyByEmployee = useMemo(() => {
    const map = new Map<number, Map<string, EmployeeDailyAttendance>>()
    allDailyRows.forEach((row) => {
      if (!map.has(row.employeeId)) map.set(row.employeeId, new Map())
      map.get(row.employeeId)!.set(isoDate(row.attendanceDate), row)
    })
    return map
  }, [allDailyRows])
  const balanceMap = useMemo(() => new Map(reviewContext.leaveBalances.map((row) => [`${row.employeeId}:${row.leaveTypeCode.toLowerCase()}`, row.balance])), [reviewContext.leaveBalances])
  const summary = useMemo(() => monthlyRows.reduce((acc, row) => {
    const status = calendarReviewStatus(row)
    if (status === 'Ready') acc.ready += 1
    if (status === 'Missing attendance') acc.missing += 1
    if (status === 'Check values') acc.check += 1
    acc.workingDays += toNumber(row.workingDays)
    acc.presentDays += toNumber(row.presentDays)
    acc.payableDays += toNumber(row.payableDays)
    acc.lopDays += toNumber(row.lopDays)
    return acc
  }, { total: monthlyRows.length, ready: 0, missing: 0, check: 0, workingDays: 0, presentDays: 0, payableDays: 0, lopDays: 0 }), [monthlyRows, locationReviewEmployees])
  const issueRows = useMemo(() => monthlyRows.filter((row) => calendarReviewStatus(row) !== 'Ready'), [monthlyRows, locationReviewEmployees])
  const reviewPatternText = useMemo(() => {
    if (group) return `${group.name} / ${group.workWeek || 'No off pattern selected'}`
    const groupPatterns = unique(monthlyRows.map(row => row.workWeek))
    if (groupPatterns.length > 1) return `${groupPatterns.length} group off patterns`
    return reviewContext.schedule.workWeek || groupPatterns[0] || 'No off pattern selected'
  }, [group, monthlyRows, reviewContext.schedule.workWeek])

  const normalizeStatus = (status?: string) => {
    const text = (status || '').trim()
    if (!text) return ''
    if (['p', 'present'].includes(text.toLowerCase())) return 'Present'
    if (['a', 'absent'].includes(text.toLowerCase())) return 'A'
    if (['wo', 'weekly off', 'week off'].includes(text.toLowerCase())) return 'WO'
    if (['h', 'holiday'].includes(text.toLowerCase())) return 'H'
    return activeLeaveTypes.find((leaveType) => leaveType.code.toLowerCase() === text.toLowerCase() || leaveType.name.toLowerCase() === text.toLowerCase())?.code ?? text.toUpperCase()
  }
  const payableForStatus = (status: DailyStatus, hours = 0, hasTimes = false) => {
    const normalized = normalizeStatus(status)
    if (normalized === 'Present') {
      if (hasTimes) return hours >= settings.minimumHoursForFullDay ? 1 : hours >= settings.minimumHoursForHalfDay ? 0.5 : 0
      return 1
    }
    if (['WO', 'H'].includes(normalized)) return 1
    if (['A', ''].includes(normalized)) return 0
    return leaveTypeByCode.get(normalized.toLowerCase())?.type === 'Paid' ? 1 : 0
  }
  const workWeekFor = (row: EmployeeMonthlyAttendance) => group ? group.workWeek || row.workWeek : cycleSettings.workWeek || reviewContext.schedule.workWeek
  const isWorkingDate = (row: EmployeeMonthlyAttendance, date: string) => {
    const workWeek = workWeekFor(row)
    return isWorkingDateFor(workWeek, date, workWeekConfigMap.get(workWeek))
  }
  const holidayFor = (row: EmployeeMonthlyAttendance, date: string) => reviewContext.holidays.find((holiday) =>
    isoDate(holiday.startDate) <= date && isoDate(holiday.endDate) >= date && (holiday.allLocations || !holiday.workLocationIds.length || holiday.workLocationIds.includes(row.workLocationId)))
  const defaultStatusFor = (row: EmployeeMonthlyAttendance, date: string) => holidayFor(row, date) ? 'H' : isWorkingDate(row, date) ? '' : 'WO'
  const totalHoursFor = (row: EmployeeDailyAttendance) => resolveAttendanceShift(reviewContext, row.employeeId, row.attendanceDate) ? toNumber(row.totalHours) : toNumber(row.totalHours) || hoursBetween(row.checkInTime, row.checkOutTime)
  const makeRow = (employeeId: number, date: string, status: DailyStatus, existing?: EmployeeDailyAttendance, patch: RowPatch = {}): EmployeeDailyAttendance => {
    const normalized = normalizeStatus(status)
    const manual = manualHalfDayAttendance(normalized, patch)
    if (manual) return { id: existing?.id ?? 0, clientId, employeeId, attendanceDate: date, ...manual, remarks: existing?.remarks || '' }
    const shift = resolveAttendanceShift(reviewContext, employeeId, date)
    const explicit = hasExplicitAttendancePolicy(reviewContext, employeeId)
    const checkIn = normalized === 'Present' ? apiTime(patch.checkInTime !== undefined ? patch.checkInTime : existing?.checkInTime || (explicit ? null : shift?.startTime || settings.checkInTime)) : null
    const checkOut = normalized === 'Present' ? apiTime(patch.checkOutTime !== undefined ? patch.checkOutTime : existing?.checkOutTime || (explicit ? null : shift?.endTime || settings.checkOutTime)) : null
    const calculated = normalized === 'Present' ? calculateReviewShift(reviewContext, employeeId, date, checkIn, checkOut) : null
    const hours = normalized === 'Present' ? calculated?.hours ?? hoursBetween(checkIn, checkOut) : 0
    // A saved weekly off already includes the server's dated entitlement rule.
    const savedWeeklyOff = normalized === 'WO' && existing?.status === 'WO' ? existing.payableValue : undefined
    const payableValue = savedWeeklyOff ?? calculated?.payable ?? patch.payableValue ?? payableForStatus(normalized, hours, Boolean(checkIn && checkOut))
    return { id: existing?.id ?? 0, clientId, employeeId, attendanceDate: date, status: normalized, payableValue: Math.max(0, Math.min(1, payableValue)), checkInTime: checkIn, checkOutTime: checkOut, totalHours: hours, remarks: existing?.remarks || '' }
  }
  const cellText = (status: string, payableValue: number) => status === manualHalfDayStatus ? 'P.5' : status === 'Present' ? payableValue === 0.5 ? 'P.5' : 'P' : payableValue === 0.5 ? `${status}.5` : status
  const gridCell = (employee: EmployeeMonthlyAttendance, date: string) => {
    const row = dailyByEmployee.get(employee.employeeId)?.get(date)
    const status = row ? normalizeStatus(row.status) : defaultStatusFor(employee, date)
    const holiday = holidayFor(employee, date)
    if (!status) return { text: '-', cls: 'missing', title: 'Missing', status: '', row: undefined as EmployeeDailyAttendance | undefined, hoursText: '' }
    const shift = resolveAttendanceShift(reviewContext, employee.employeeId, date)
    const hours = row ? totalHoursFor(row) : 0
    const payable = row ? toNumber(row.payableValue) : 0
    const leave = leaveTypeByCode.get(status.toLowerCase())
    const cls = status === manualHalfDayStatus ? 'half' : status === 'Present'
      ? hours > 0 && hours < (shift?.minimumHalfDayHours ?? settings.minimumHoursForHalfDay) ? 'short' : hours > 0 && hours < (shift?.minimumFullDayHours ?? settings.minimumHoursForFullDay) ? 'half' : payable === 0.5 ? 'half' : payable === 0 ? 'short' : 'present'
      : status === 'WO' ? 'weekoff' : status === 'H' ? 'holiday' : status === 'A' ? 'absent' : leave?.type === 'Paid' ? 'paid' : 'absent'
    const weeklyOffPending = status === 'WO' && row?.remarks?.includes('pending=true')
    const weeklyOffText = !row || !row.id && !row.locationSource || dirtyCellKeys.has(attendanceCellKey(employee.employeeId, date)) ? 'On save' : row.locationSource?.reviewRequired || weeklyOffPending ? 'Review' : payable > 0 ? 'Paid' : 'Unpaid'
    const hoursText = status === 'WO' ? weeklyOffText : status === 'Present' && hours > 0 ? `${hours.toFixed(hours % 1 ? 1 : 0)}h` : ''
    const title = row?.locationSource ? `${status === 'WO' ? `Weekly off: ${weeklyOffText}. ` : ''}Saved location attendance. Edit the location calendar to preserve the breakup.${row.locationSource.reviewRequired ? ' Review the saved source/policy.' : ''}` : status === 'WO' ? `Weekly off: ${weeklyOffText}. ${row?.remarks || 'Entitlement is calculated when attendance is saved.'}` : holiday?.name || leave?.name || status
    return { text: shift && status === 'Present' && payable === 0 ? 'A' : cellText(status, payable), cls, title, status, row, hoursText }
  }
  const missingCountFor = (employee: EmployeeMonthlyAttendance) => monthDays.filter((date) => !normalizeStatus(dailyByEmployee.get(employee.employeeId)?.get(date)?.status) && !defaultStatusFor(employee, date)).length
  const rowTone = (row: EmployeeMonthlyAttendance) => calendarReviewStatus(row) === 'Ready' ? 'ready' : calendarReviewStatus(row) === 'Missing attendance' ? 'warn' : 'danger'
  const shouldSkipBulk = (employee: EmployeeMonthlyAttendance, date: string) => {
    if (locationEmployees.has(employee.employeeId)) return true
    const defaultStatus = defaultStatusFor(employee, date)
    const current = defaultStatus || normalizeStatus(dailyByEmployee.get(employee.employeeId)?.get(date)?.status)
    return current === 'WO' || current === 'H' || leaveTypeByCode.has(current.toLowerCase())
  }

  const loadMonthly = async () => {
    const requested = calendarScopeRef.current, loadId = ++monthlyLoadSequence.current
    setLoadingMonthly(true); setCalendarError('')
    try {
      const scopeLocationId = group?.workLocationId || 0
      const contextResult = await getAttendanceReviewContextResult(clientId, month, scopeLocationId)
      if (calendarScopeRef.current !== requested || monthlyLoadSequence.current !== loadId) return false
      if (!contextResult.ok) throw new Error(contextResult.error || 'Unable to load attendance review context.')
      const context = contextResult.data
      const nextCycle = group
        ? { attendanceCycleStartDay: group.attendanceCycleStartDay, attendanceCycleEndDay: group.attendanceCycleEndDay }
        : context.preferences
      const nextRange = cycleRangeFor(month, nextCycle.attendanceCycleStartDay, nextCycle.attendanceCycleEndDay)
      const dailyMonths = monthsInRange(nextRange.start, nextRange.end)
      const [rowsResult, leaveTypeResult, dailyGridResults, dropdownResult, locationResults] = await Promise.all([
        getMonthlyAttendanceResult(clientId, month, scopeLocationId),
        getLeaveTypesResult(clientId),
        Promise.all(dailyMonths.map(item => getDailyAttendanceGridResult(clientId, item, scopeLocationId))),
        getDropdownsResult(),
        Promise.all(dailyMonths.map(item => getManualLocationAttendance(clientId, item)))
      ])
      const failedResult = [rowsResult, leaveTypeResult, dropdownResult, ...dailyGridResults, ...locationResults].find(result => !result.ok)
      if (calendarScopeRef.current !== requested || monthlyLoadSequence.current !== loadId) return false
      if (failedResult) throw new Error(failedResult.error || 'Unable to load attendance review data.')
      const rows = rowsResult.data
      const leaveTypeRows = leaveTypeResult.data
      const dailyGridRows = dailyGridResults.map(result => result.data)
      const dropdownRows = dropdownResult.data
      const groupEmployeeIds = new Set(group?.employeeIds ?? [])
      const scopedRows = group ? rows.filter(row => groupEmployeeIds.has(row.employeeId)) : rows
      const projectedRows = locationAttendanceCalendar(dailyGridRows.flat(), locationResults.map(result => result.data), clientId)
      const scopedDailyRows = projectedRows.filter(row => !group || groupEmployeeIds.has(row.employeeId))
      setMonthlyRows(scopedRows); setLeaveTypes(leaveTypeRows); setAllDailyRows(scopedDailyRows); setReviewContext(context); setDropdowns(dropdownRows); setDirtyCellKeys(new Set()); setSelectedCellKeys(new Set()); setCellSelectionMode(null); setCellSelectionAnchor(null); setGridEdit(null)
      return true
    } catch (error) {
      if (calendarScopeRef.current === requested && monthlyLoadSequence.current === loadId) { const message = error instanceof Error ? error.message : 'Unable to load monthly attendance'; setCalendarError(message); onMessage(message, 'error') }
      return false
    } finally {
      if (calendarScopeRef.current === requested && monthlyLoadSequence.current === loadId) setLoadingMonthly(false)
    }
  }

  useEffect(() => { void loadMonthly(); return () => { monthlyLoadSequence.current += 1 } }, [clientId, group?.id, group?.workLocationId, groupEmployeeKey, month])

  const gridRowMap = (rows: EmployeeDailyAttendance[]) => new Map(rows.map((row) => [attendanceCellKey(row.employeeId, isoDate(row.attendanceDate)), row]))
  const upsertGridRow = (rows: Map<string, EmployeeDailyAttendance>, employeeId: number, date: string, status: DailyStatus, patch: RowPatch = {}) => {
    if (locationEmployees.has(employeeId)) return false
    const key = attendanceCellKey(employeeId, date)
    rows.set(key, makeRow(employeeId, date, status, rows.get(key), patch))
    return true
  }
  const updateGridStatus = (employeeId: number, date: string, status: DailyStatus) => {
    if (saving || uploading || loadingMonthly || calendarError || locationEmployees.has(employeeId) || !normalizeStatus(status)) return
    setAllDailyRows((rows) => {
      const next = gridRowMap(rows)
      upsertGridRow(next, employeeId, date, status)
      return Array.from(next.values())
    })
    setDirtyCellKeys((keys) => new Set(keys).add(attendanceCellKey(employeeId, date)))
    setGridEdit(null)
  }
  const validateLeaveBalances = (prepared: Map<number, EmployeeDailyAttendance[]>) => {
    const requested = new Map<string, number>()
    prepared.forEach((rows, employeeId) => rows.forEach((row) => {
      const leave = leaveTypeByCode.get(normalizeStatus(row.status).toLowerCase())
      if (!leave || leave.type !== 'Paid' || leave.allowNegativeLeaveBalance) return
      const key = `${employeeId}:${leave.code.toLowerCase()}`
      requested.set(key, (requested.get(key) || 0) + (toNumber(row.payableValue) || 1))
    }))
    for (const [key, days] of requested) {
      const balance = balanceMap.get(key) || 0
      if (days > balance + 0.001) {
        const [employeeId, code] = key.split(':')
        const employee = monthlyRows.find((row) => row.employeeId === Number(employeeId))
        return `${employee?.employeeName || 'Employee'} ${code.toUpperCase()} balance ${balance}; selected ${days}.`
      }
    }
    return ''
  }
  const saveGridChanges = async (sourceRows = allDailyRows, keys = dirtyCellKeys) => {
    if (!keys.size || saving || loadingMonthly || calendarError) return
    if (!settings.rules?.allowManualHalfDay && sourceRows.some(row => keys.has(attendanceCellKey(row.employeeId, isoDate(row.attendanceDate))) && row.status === manualHalfDayStatus)) {
      onMessage('Enable manual half-day attendance in Leave & Attendance settings for this client.', 'warning'); return
    }
    const rowByKey = new Map(sourceRows.map((row) => [attendanceCellKey(row.employeeId, isoDate(row.attendanceDate)), row]))
    const prepared = new Map<number, EmployeeDailyAttendance[]>()
    keys.forEach((key) => {
      const row = rowByKey.get(key)
      if (!row || locationEmployees.has(row.employeeId) || !normalizeStatus(row.status)) return
      const normalized = makeRow(row.employeeId, isoDate(row.attendanceDate), row.status, row, { checkInTime: row.checkInTime, checkOutTime: row.checkOutTime, payableValue: row.payableValue })
      const employeeRows = prepared.get(row.employeeId) ?? []
      employeeRows.push(normalized)
      prepared.set(row.employeeId, employeeRows)
    })
    if (!prepared.size) {
      onMessage('Select a status for at least one edited cell.', 'warning')
      return
    }
    const balanceError = validateLeaveBalances(prepared)
    if (balanceError) { onMessage(balanceError, 'error'); return }
    const preparedRows = Array.from(prepared.values()).flat()
    const sourceByKey = new Map(sourceRows.map(row => [attendanceCellKey(row.employeeId, isoDate(row.attendanceDate)), row]))
    const employeeById = new Map(monthlyRows.map(row => [row.employeeId, row]))
    const rollupEmployeeIds = Array.from(prepared.keys()).filter(employeeId => {
      const employee = employeeById.get(employeeId)
      return employee && monthDays.every(date => sourceByKey.has(attendanceCellKey(employeeId, date)) || Boolean(defaultStatusFor(employee, date)))
    })
    const rowsToSave = [...preparedRows]
    rollupEmployeeIds.forEach(employeeId => {
      const employee = employeeById.get(employeeId)
      if (!employee) return
      monthDays.forEach(date => {
        if (sourceByKey.has(attendanceCellKey(employeeId, date))) return
        const status = defaultStatusFor(employee, date)
        if (status) rowsToSave.push(makeRow(employeeId, date, status))
      })
    })
    setSaveProgress({ open: true, state: 'uploading', percent: 1, summary: attendanceSaveStatus(clientId, month, rowsToSave.length, 'Queueing attendance save') })
    setSaving(true)
    try {
      const start = await startDailyAttendanceBatchJob(clientId, month, rowsToSave, rollupEmployeeIds)
      if (!start.ok || !start.data.jobId) {
        const message = start.data.errors?.[0] || start.error || 'Unable to start attendance save.'
        const failed = { ...attendanceSaveStatus(clientId, month, rowsToSave.length, 'Failed'), ...start.data, state: 'Failed' as const, stage: 'Failed', totalRows: start.data.totalRows || rowsToSave.length, errors: start.data.errors?.length ? start.data.errors : [message] }
        setSaveProgress({ open: true, state: 'error', percent: 100, summary: failed })
        onMessage(message, 'error')
        return
      }
      let job = { ...start.data, totalRows: start.data.totalRows || rowsToSave.length, errors: start.data.errors ?? [] }
      const pollingStartedAt = Date.now()
      let consecutivePollFailures = 0
      let mustConfirmJob = true
      while (mustConfirmJob || job.state === 'Queued' || job.state === 'Processing') {
        setSaveProgress({ open: true, state: 'uploading', percent: attendanceSavePercent(job), summary: job })
        await wait(job.state === 'Queued' || job.state === 'Processing' ? 700 : 100)
        const latest = await getDailyAttendanceBatchJob(job.jobId)
        if (!latest.ok) {
          consecutivePollFailures += 1
          if (consecutivePollFailures >= 5) throw new Error(`${latest.error || 'Unable to read attendance save progress.'} The background save may still be running; refresh the review before retrying.`)
          await wait(consecutivePollFailures * 500)
          continue
        }
        consecutivePollFailures = 0
        mustConfirmJob = false
        job = { ...latest.data, clientId: latest.data.clientId || clientId, month: latest.data.month || month, totalRows: latest.data.totalRows || job.totalRows || rowsToSave.length, errors: latest.data.errors ?? [] }
        if (Date.now() - pollingStartedAt > 15 * 60 * 1000) throw new Error('Attendance save is taking longer than expected. The background job is still available; refresh the review before retrying.')
      }
      if (job.state !== 'Completed') {
        const message = job.errors?.[0] || 'Attendance save failed. No cells were saved.'
        setSaveProgress({ open: true, state: 'error', percent: attendanceSavePercent(job), summary: { ...job, stage: job.stage || 'Failed', errors: job.errors?.length ? job.errors : [message] } })
        onMessage(message, 'error')
        return
      }
      const savedCells = job.savedRows
      if (activeScope.current.clientId !== clientId || activeScope.current.month !== month || activeScope.current.groupId !== (group?.id ?? 0)) {
        setDirtyCellKeys(new Set())
        setSaveProgress({ open: true, state: 'success', percent: 100, summary: { ...job, stage: 'Saved - refresh required' } })
        onMessage(`${savedCells} attendance ${savedCells === 1 ? 'cell' : 'cells'} saved. Attendance scope changed; refresh the selected review to load the result.`, 'warning')
        return
      }
      setSaveProgress({ open: true, state: 'uploading', percent: 99, summary: { ...job, stage: 'Refreshing attendance review' } })
      const refreshed = await loadMonthly()
      if (!refreshed) {
        setDirtyCellKeys(new Set())
        setSaveProgress({ open: true, state: 'success', percent: 100, summary: { ...job, stage: 'Saved - refresh required' } })
        onMessage(`${savedCells} attendance ${savedCells === 1 ? 'cell' : 'cells'} saved, but the review could not refresh. Click Refresh review before making more changes.`, 'warning')
        return
      }
      setSaveProgress({ open: true, state: 'success', percent: 100, summary: { ...job, stage: job.stage || 'Completed' } })
      onMessage(`${savedCells} attendance ${savedCells === 1 ? 'cell' : 'cells'} saved for ${prepared.size} ${prepared.size === 1 ? 'employee' : 'employees'}.`, 'success')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to save attendance.'
      setSaveProgress((current) => ({ open: true, state: 'error', percent: current.percent, summary: { ...current.summary, state: 'Failed', stage: 'Failed', errors: [message] } }))
      onMessage(message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const exportAttendanceCsv = async () => {
    const requested = calendarScopeRef.current
    try {
      const result = await getWorkLocationsResult()
      if (calendarScopeRef.current !== requested) return
      if (!result.ok) throw Error(result.error || 'Work locations could not be read for the attendance export.')
      const locations = new Map(result.data.filter(location => location.clientId === clientId).map(location => [location.id, location]))
      const rows = [
        ['EmployeeCode', 'EmployeeName', 'EmployeeId', 'Department', 'WorkLocationId', 'WorkLocation', 'State', ...monthDays],
        ...filteredRows.map((row) => [row.employeeCode, row.employeeName, row.employeeId, row.department, row.workLocationId || 0, locations.get(row.workLocationId)?.name || '', locations.get(row.workLocationId)?.state || '', ...monthDays.map((date) => {
          const cell = gridCell(row, date), source = cell.row
          if (cell.text === '-') return ''
          return source?.status === 'Present' && source.checkInTime && source.checkOutTime ? `${cell.text} ${cleanTime(source.checkInTime)}-${cleanTime(source.checkOutTime)}` : cell.text
        })])
      ]
      const blob = new Blob([rows.map((row) => row.map(csvEscape).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob); link.download = `attendance-${month}.csv`; link.click(); URL.revokeObjectURL(link.href)
    } catch (error) { if (calendarScopeRef.current === requested) onMessage(error instanceof Error ? error.message : 'Attendance export could not be downloaded.', 'error') }
  }
  const importMonthlyTotals = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || saving || uploading || loadingMonthly || calendarError || group?.attendanceMode !== 'Monthly') return
    if (dirtyCellKeys.size) { onMessage('Save or refresh pending calendar edits before importing monthly totals.', 'warning'); return }
    const scope = { clientId, month, groupId: group.id }
    const requested = calendarScopeRef.current
    setSaving(true)
    try {
      const rows = prepareMonthlyAttendanceImport(parseCsv(await file.text()), monthlyRows, month)
      if (rows.some(row => locationEmployees.has(row.employeeId))) throw Error('This file includes saved location attendance. Import it in Location calendar to preserve the location breakup.')
      const response = await saveMonthlyAttendance(clientId, month, rows)
      if (!response.ok) throw Error(response.error || 'Monthly attendance import could not be confirmed. Refresh before retrying.')
      if (JSON.stringify(activeScope.current) !== JSON.stringify(scope) || calendarScopeRef.current !== requested) return
      await loadMonthly()
      if (calendarScopeRef.current === requested) onMessage(`${rows.length} monthly attendance totals saved. No daily dates were generated.`, 'success')
    } catch (error) { if (calendarScopeRef.current === requested) onMessage(error instanceof Error ? error.message : 'Monthly attendance import failed.', 'error') }
    finally { setSaving(false) }
  }
  const parseAttendanceCell = (value: string) => {
    const text = value.trim()
    if (!text) return null
    const timeMatch = text.match(/(\d{1,2}:\d{2})\s*(?:-|to)\s*(\d{1,2}:\d{2})/i)
    let code = timeMatch ? text.replace(timeMatch[0], '').replace('@', '').trim() : text
    const half = /\.5$/i.test(code)
    code = code.replace(/\.5$/i, '').trim()
    const status = half && !timeMatch && normalizeStatus(code) === 'Present' ? manualHalfDayStatus : code ? normalizeStatus(code) : timeMatch ? 'Present' : ''
    if (!status) return null
    return { status, patch: { payableValue: half ? 0.5 : payableForStatus(status), checkInTime: timeMatch ? apiTime(timeMatch[1]) : undefined, checkOutTime: timeMatch ? apiTime(timeMatch[2]) : undefined } as RowPatch }
  }
  const importAttendanceCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    if (saving || uploading || loadingMonthly || calendarError) return
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const requested = calendarScopeRef.current
    setUploading(true)
    try {
    const content = await file.text()
    if (calendarScopeRef.current !== requested) return
    const rows = parseCsv(content), header = rows[0]?.map((value) => value.trim()) ?? []
    const dateIndexes = monthDays.map((date) => header.findIndex((column) => column === date))
    if (dateIndexes.some((index) => index < 0)) { onMessage('Selected file does not match current month template.', 'error'); return }
    const employeeIdIndex = header.findIndex((column) => column === 'EmployeeId'), employeeCodeIndex = header.findIndex((column) => column === 'EmployeeCode')
    const byId = new Map(monthlyRows.map((row) => [String(row.employeeId), row.employeeId])), byCode = new Map(monthlyRows.map((row) => [row.employeeCode.toLowerCase(), row.employeeId]))
    const nextRows = gridRowMap(allDailyRows)
    const imported = new Set<number>()
    const importedCellKeys = new Set<string>()
    for (const row of rows.slice(1)) {
      const employeeId = byId.get(row[employeeIdIndex]?.trim()) ?? byCode.get(row[employeeCodeIndex]?.trim().toLowerCase())
      if (!employeeId) continue
      if (locationEmployees.has(employeeId)) throw Error('This file includes saved location attendance. Import it in Location calendar to preserve the location breakup.')
      monthDays.forEach((date, index) => {
        const parsed = parseAttendanceCell(row[dateIndexes[index]] ?? '')
        if (!parsed) return
        if (!upsertGridRow(nextRows, employeeId, date, parsed.status, parsed.patch)) return
        imported.add(employeeId)
        importedCellKeys.add(attendanceCellKey(employeeId, date))
      })
    }
    if (!imported.size) { onMessage('No attendance rows imported.', 'warning'); return }
    const saveKeys = new Set([...dirtyCellKeys, ...importedCellKeys])
    const nextGridRows = Array.from(nextRows.values())
    if (!settings.rules?.allowManualHalfDay && nextGridRows.some(row => importedCellKeys.has(attendanceCellKey(row.employeeId, isoDate(row.attendanceDate))) && row.status === manualHalfDayStatus)) {
      onMessage('Enable manual half-day attendance in Leave & Attendance settings for this client.', 'warning'); return
    }
    setAllDailyRows(nextGridRows); setDirtyCellKeys(saveKeys)
    await saveGridChanges(nextGridRows, saveKeys)
    } catch (error) { if (calendarScopeRef.current === requested) onMessage(error instanceof Error ? error.message : 'Attendance import failed.', 'error') }
    finally { if (calendarScopeRef.current === requested) setUploading(false) }
  }
  const applyBulkToEmployees = (employees: EmployeeMonthlyAttendance[], dates: string[], label: string) => {
    if (saving || uploading || loadingMonthly || calendarError) return
    if (!dates.length) { onMessage('No dates match selected bulk scope.', 'warning'); return }
    const nextRows = gridRowMap(allDailyRows)
    const touchedCells = new Set<string>()
    let applied = 0, skipped = 0
    employees.forEach((row) => {
      dates.forEach((date) => {
        if (shouldSkipBulk(row, date)) { skipped += 1; return }
        if (!upsertGridRow(nextRows, row.employeeId, date, bulkStatus)) return
        touchedCells.add(attendanceCellKey(row.employeeId, date))
        applied += 1
      })
    })
    if (!applied) { onMessage('Only protected days matched. Nothing changed.', 'warning'); return }
    setAllDailyRows(Array.from(nextRows.values()))
    setDirtyCellKeys((keys) => new Set([...keys, ...touchedCells]))
    onMessage(`Applied ${normalizeStatus(bulkStatus)} to ${label}. ${skipped ? `${skipped} protected skipped.` : ''}`, 'success')
  }
  const bulkApplyVisible = () => applyBulkToEmployees(filteredRows, guardedBulkDates, `${filteredRows.length} employees / ${guardedBulkDates.length} dates`)
  const applyEmployeeRow = (row: EmployeeMonthlyAttendance) => applyBulkToEmployees([row], guardedRowDates, row.employeeName)
  const toggleCellSelectionMode = (mode: Exclude<CellSelectionMode, null>) => {
    if (saving || uploading || loadingMonthly || calendarError || typeof mode === 'number' && locationEmployees.has(mode)) return
    setCellSelectionMode((current) => current === mode ? null : mode)
    setGridEdit(null)
  }
  const handleCellClick = (event: ReactMouseEvent<HTMLTableCellElement>, employeeId: number, date: string) => {
    if (saving || uploading || loadingMonthly || calendarError || locationEmployees.has(employeeId)) return
    const selecting = cellSelectionMode === 'all' || cellSelectionMode === employeeId || event.ctrlKey || event.metaKey || event.shiftKey
    if (!selecting) {
      setGridEdit({ employeeId, date })
      setCellSelectionAnchor({ employeeId, date })
      return
    }
    setSelectedCellKeys(current => selectAttendanceCell(current,
      cellSelectionAnchor ? { rowKey: String(cellSelectionAnchor.employeeId), date: cellSelectionAnchor.date } : null,
      { rowKey: String(employeeId), date }, filteredRows.filter(row => !locationEmployees.has(row.employeeId)).map(row => String(row.employeeId)), monthDays, event.shiftKey))
    if (!event.shiftKey || !cellSelectionAnchor) setCellSelectionAnchor({ employeeId, date })
    setGridEdit(null)
  }
  const selectColumn = (date: string) => {
    if (saving || uploading || loadingMonthly || calendarError || !monthDays.includes(date)) return
    setBulkScope('date'); setBulkDate(date)
    const editableRows = filteredRows.filter(row => !locationEmployees.has(row.employeeId))
    setSelectedCellKeys(new Set(editableRows.map(row => attendanceCellKey(row.employeeId, date))))
    setCellSelectionAnchor(editableRows[0] ? { employeeId: editableRows[0].employeeId, date } : null)
    setGridEdit(null)
  }
  const selectEmployeeRow = (row: EmployeeMonthlyAttendance) => {
    if (saving || uploading || loadingMonthly || calendarError || locationEmployees.has(row.employeeId)) return
    setSelectedCellKeys(new Set(monthDays.map(date => attendanceCellKey(row.employeeId, date))))
    setCellSelectionAnchor(monthDays[0] ? { employeeId: row.employeeId, date: monthDays[0] } : null)
    setGridEdit(null)
  }
  const selectAllVisibleCells = () => {
    if (saving || uploading || loadingMonthly || calendarError) return
    const editableRows = filteredRows.filter(row => !locationEmployees.has(row.employeeId))
    setSelectedCellKeys(new Set(editableRows.flatMap(row => monthDays.map(date => attendanceCellKey(row.employeeId, date)))))
    setCellSelectionAnchor(editableRows[0] && monthDays[0] ? { employeeId: editableRows[0].employeeId, date: monthDays[0] } : null)
    setGridEdit(null)
  }
  const handleKeyboardSelect = (row: EmployeeMonthlyAttendance, date: string, extend: boolean, origin?: { row: EmployeeMonthlyAttendance; date: string }) => {
    if (saving || uploading || loadingMonthly || calendarError || locationEmployees.has(row.employeeId)) return
    const anchor = cellSelectionAnchor || (extend && origin ? { employeeId: origin.row.employeeId, date: origin.date } : null)
    if (extend) setSelectedCellKeys(current => selectAttendanceCell(current,
      anchor ? { rowKey: String(anchor.employeeId), date: anchor.date } : null,
      { rowKey: String(row.employeeId), date }, filteredRows.filter(item => !locationEmployees.has(item.employeeId)).map(item => String(item.employeeId)), monthDays, true))
    if (!extend || !cellSelectionAnchor) setCellSelectionAnchor(extend && anchor ? anchor : { employeeId: row.employeeId, date })
    setGridEdit(null)
  }
  const pasteAttendanceCells = (clipboard: string, row: EmployeeMonthlyAttendance, date: string) => {
    if (saving || uploading || loadingMonthly || calendarError) return
    try {
      const changes = planAttendancePaste(clipboard, filteredRows.map(item => String(item.employeeId)), monthDays,
        { rowKey: String(row.employeeId), date }, raw => {
          if (!raw.trim()) return null
          const value = ({ '1': 'P', '0': 'A', '0.5': manualHalfDayStatus } as Record<string, string>)[raw.trim()] || raw
          const parsed = parseAttendanceCell(value)
          if (parsed?.status === manualHalfDayStatus && !settings.rules?.allowManualHalfDay) throw Error('Enable manual half-day attendance in Leave & Attendance settings for this client.')
          if (!parsed || !statusChoices.some(choice => choice.value === parsed.status)) throw Error(`Unsupported attendance value: ${raw}. Use a configured attendance status.`)
          for (const time of [parsed.patch.checkInTime, parsed.patch.checkOutTime]) if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d:00$/.test(time)) throw Error(`Invalid attendance time: ${raw}. Use a valid hour and minute.`)
          return parsed
        })
      if (!changes.length) { onMessage('No attendance values were pasted.', 'warning'); return }
      if (changes.some(change => locationEmployees.has(Number(change.rowKey)))) throw Error('The pasted range includes saved location attendance. Edit those dates in Location calendar to preserve the breakup.')
      const nextRows = gridRowMap(allDailyRows), touchedCells = new Set<string>()
      for (const change of changes) {
        const employeeId = Number(change.rowKey)
        if (!upsertGridRow(nextRows, employeeId, change.date, change.value.status, change.value.patch)) continue
        touchedCells.add(attendanceCellKey(employeeId, change.date))
      }
      setAllDailyRows(Array.from(nextRows.values()))
      setDirtyCellKeys(current => new Set([...current, ...touchedCells]))
      setSelectedCellKeys(touchedCells); setCellSelectionAnchor({ employeeId: row.employeeId, date }); setGridEdit(null)
      onMessage(`Pasted ${touchedCells.size} attendance cells. Review and save the changes.`, 'success')
    } catch (error) { onMessage(error instanceof Error ? error.message : 'Review the pasted attendance cells.', 'warning') }
  }
  const applySelectedCells = () => {
    if (saving || uploading || loadingMonthly || calendarError) return
    if (!selectedCellKeys.size) { onMessage('Select one or more attendance cells first.', 'warning'); return }
    const nextRows = gridRowMap(allDailyRows)
    const touchedCells = new Set<string>()
    selectedCellKeys.forEach((key) => {
      const { employeeId, date } = attendanceCellFromKey(key)
      if (!employeeId || !monthDays.includes(date)) return
      if (!upsertGridRow(nextRows, employeeId, date, bulkStatus)) return
      touchedCells.add(key)
    })
    if (!touchedCells.size) { onMessage('No valid attendance cells were selected.', 'warning'); return }
    setAllDailyRows(Array.from(nextRows.values()))
    setDirtyCellKeys((keys) => new Set([...keys, ...touchedCells]))
    setSelectedCellKeys(new Set())
    setCellSelectionAnchor(null)
    onMessage(`Applied ${normalizeStatus(bulkStatus)} to ${touchedCells.size} selected ${touchedCells.size === 1 ? 'cell' : 'cells'}.`, 'success')
  }

  const toolbar = <div className={headerControlsSlot ? 'attendance-review-toolbar' : 'attendance-toolbar attendance-simple-toolbar'}>
      <AttendancePayrollNavigation headerSlot={headerControlsSlot === 'attendance-review-page-controls' ? 'attendance-review-navigation-controls' : undefined} onNavigate={onPayrollNavigate} month={month} workLocationId={navigationLocationId} employeeIds={monthlyRows.map(row => row.employeeId)} busy={saving || uploading} canContinue={!loadingMonthly && !calendarError && !!monthlyRows.length} hasUnsavedChanges={dirtyCellKeys.size > 0} />
      <div className="attendance-review-controls">
      <div
        aria-disabled={saving || uploading}
        style={{ display: 'contents', ...(saving || uploading ? { pointerEvents: 'none' as const } : {}) }}
      >
        {clientControl}
      </div>
      <label className={headerControlsSlot ? 'attendance-review-field attendance-review-month' : 'attendance-cycle-field'}><span><CalendarOutlined /> Payroll month / cycle</span><Input disabled={saving || uploading} type="month" value={month} onChange={(event) => setMonth(event.target.value)} /><small>{cycleRangeDisplay}</small></label>
      <Button className="attendance-review-refresh" aria-label="Refresh review" title="Refresh review" icon={<ReloadOutlined />} onClick={loadMonthly} loading={loadingMonthly} disabled={saving || uploading}>Refresh review</Button>{!viewControls && <Button icon={<EnvironmentOutlined />} disabled={saving || uploading || dirtyCellKeys.size > 0} onClick={onOpenLocationGrid}>Location-wise attendance</Button>}
      {viewControls}
      </div>
    </div>
  return <div className="manual-attendance attendance-date-calendar">
    <AttendanceApprovalNotice clientId={clientId} month={month} />
    {headerControlsSlot ? <PageHeaderPortal slot={headerControlsSlot}>{toolbar}</PageHeaderPortal> : toolbar}
    {calendarError && <Alert type="error" showIcon message="Attendance could not be loaded" description={calendarError} action={<Button onClick={loadMonthly} loading={loadingMonthly}>Retry attendance</Button>} />}
    {!!locationEmployees.size && <Alert type="info" showIcon message="Saved location dates are shown here. Use Location calendar to edit their breakup." action={<Button icon={<EnvironmentOutlined />} disabled={saving || uploading || dirtyCellKeys.size > 0} onClick={onOpenLocationGrid}>Location calendar</Button>} />}
    <Card className="attendance-panel" title={<div><Typography.Title level={4}>Attendance Summary</Typography.Title><Typography.Text type="secondary">{reviewPatternText} / {cleanTime(settings.checkInTime)}-{cleanTime(settings.checkOutTime)}</Typography.Text></div>} extra={
        <span className={calendarError || issueRows.length ? 'attendance-status risk' : 'attendance-status'}>{loadingMonthly ? 'Loading attendance' : calendarError ? 'Attendance unavailable' : issueRows.length ? `${issueRows.length} employees need review` : 'Ready for payroll'}</span>
      }>
      <div className="attendance-summary">
        <span>Total employees<b>{summary.total}</b></span><span>Ready<b>{summary.ready}</b></span><span>Missing<b>{summary.missing}</b></span><span>Check values<b>{summary.check}</b></span><span>Payable Days<b>{summary.payableDays.toFixed(1)}</b></span><span>LOP<b>{summary.lopDays.toFixed(1)}</b></span>
      </div>
      <div className="attendance-next-actions">
        <label className="attendance-action-field"><span><CheckSquareOutlined /> Attendance status</span><SearchSelect disabled={writeDisabled} value={bulkStatus} onChange={(value) => setBulkStatus(String(value))} options={statusChoices} /></label>
        <label className="attendance-action-field"><span><CalendarOutlined /> Date scope</span><SearchSelect disabled={writeDisabled} value={bulkScope} onChange={(value) => setBulkScope(value as BulkScope)} options={bulkScopeOptions} /></label>
        {bulkScope === 'date' && <Input disabled={writeDisabled} className="attendance-bulk-date" type="date" min={monthDays[0]} max={monthDays[monthDays.length - 1]} value={selectedBulkDate} onChange={(event) => setBulkDate(event.target.value)} />}
        <Button icon={<CheckOutlined />} onClick={bulkApplyVisible} disabled={writeDisabled || !filteredRows.length}>Apply scope</Button>
        <Button icon={<SelectOutlined />} disabled={writeDisabled} className={cellSelectionMode === 'all' ? 'cell-selection-action active' : 'cell-selection-action'} onClick={() => toggleCellSelectionMode('all')}>{cellSelectionMode === 'all' ? 'Selecting cells' : 'Select cells'}</Button>
        <Button icon={<TableOutlined />} disabled={writeDisabled || !filteredRows.length} onClick={selectAllVisibleCells}>Select all cells</Button>
        {selectedCellKeys.size > 0 && <Button icon={<CheckSquareOutlined />} disabled={saving || uploading} className="apply-selected-action" onClick={applySelectedCells}>Apply selected ({selectedCellKeys.size})</Button>}
        {selectedCellKeys.size > 0 && <Button icon={<ClearOutlined />} disabled={writeDisabled} onClick={() => { setSelectedCellKeys(new Set()); setCellSelectionAnchor(null) }}>Clear selection</Button>}
        <Button type="primary" icon={<SaveOutlined />} onClick={() => void saveGridChanges()} loading={saving} disabled={writeDisabled || !dirtyCellKeys.size}>Save {dirtyCellKeys.size ? `(${dirtyCellKeys.size} cells)` : ''}</Button>
      </div>
      <div className="attendance-filterbar">
        <Input prefix={<SearchOutlined />} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search employee" allowClear />
        <SearchSelect value={departmentFilter} onChange={setDepartmentFilter} options={[{ value: '', label: 'All departments' }, ...departments.map((department) => ({ value: department, label: department }))]} />
        <SearchSelect value={reviewFilter} onChange={(value) => setReviewFilter(value as ReviewStatus | '')} options={[{ value: '', label: 'All status' }, { value: 'Ready', label: 'Ready' }, { value: 'Missing attendance', label: 'Missing attendance' }, { value: 'Check values', label: 'Check values' }]} />
      </div>
      <div className="attendance-table-head">
        <div><strong>Attendance Calendar</strong><span>{filteredRows.length} employees shown / {cycleRangeDisplay}</span></div>
        <Space className="attendance-table-actions" size={8}>
          <Button icon={<DownloadOutlined />} onClick={exportAttendanceCsv} disabled={!filteredRows.length}>Export</Button>
          {group?.attendanceMode === 'Monthly' && <label title="CSV required: EmployeeCode,WorkingDays,PresentDays. Optional: PayableDays,Remarks. Blank PayableDays uses PresentDays; LOP is calculated." className={`attendance-file-action ant-btn ant-btn-default${saving || uploading || loadingMonthly ? ' ant-btn-disabled' : ''}`}><input aria-label="Import reviewed monthly attendance totals" disabled={writeDisabled} type="file" accept=".csv,text/csv" onChange={importMonthlyTotals} /><UploadOutlined /><span>Import monthly totals</span></label>}
          <label className={`attendance-file-action ant-btn ant-btn-default${saving || uploading ? ' ant-btn-disabled' : ''}`}><input disabled={writeDisabled} type="file" accept=".csv,text/csv" onChange={importAttendanceCsv} /><UploadOutlined /><span>Import</span></label>
        </Space>
      </div>
      <AttendanceCalendarGrid rows={filteredRows} dates={monthDays} getRowKey={row => String(row.employeeId)}
        selectionToken={selectedCellKeys}
        getRowClassName={row => `attendance-grid-${rowTone(row)}`} getCell={gridCell} disabled={writeDisabled} isCellDisabled={row => locationEmployees.has(row.employeeId)} selectionMode={cellSelectionMode !== null}
        selectedDate={bulkScope === 'date' ? selectedBulkDate : undefined} onDateClick={selectColumn}
        isSelected={(row, date) => selectedCellKeys.has(attendanceCellKey(row.employeeId, date))}
        isEditing={(row, date) => gridEdit?.employeeId === row.employeeId && gridEdit.date === date}
        onCellClick={(event, row, date) => handleCellClick(event, row.employeeId, date)} onKeyboardSelect={handleKeyboardSelect} onPasteCells={pasteAttendanceCells}
        renderIdentity={row => <div className="employee-cell"><strong>{row.employeeName}</strong><small>{row.employeeCode || 'No code'} {row.department ? `- ${row.department}` : ''}</small><span className="employee-attendance-line"><em className={`attendance-dot ${rowTone(row)}`} /><i>{calendarReviewStatus(row)}</i><i>Pay {toNumber(row.payableDays).toFixed(1)}</i><i>LOP {toNumber(row.lopDays).toFixed(1)}</i><i>Miss {missingCountFor(row)}</i><button disabled={writeDisabled || locationEmployees.has(row.employeeId)} type="button" className="row-apply" onClick={() => applyEmployeeRow(row)}><CheckOutlined /> Apply row</button><button disabled={writeDisabled || locationEmployees.has(row.employeeId)} type="button" className={cellSelectionMode === row.employeeId ? 'row-apply row-select-cells active' : 'row-apply row-select-cells'} onClick={() => toggleCellSelectionMode(row.employeeId)}><SelectOutlined />{cellSelectionMode === row.employeeId ? 'Selecting' : 'Select cells'}</button><button disabled={writeDisabled || locationEmployees.has(row.employeeId)} type="button" className="row-apply" onClick={() => selectEmployeeRow(row)}><CheckSquareOutlined /> Select row</button></span></div>}
        renderEditor={(row, date) => {
          const cell = gridCell(row, date)
          const editStatus = cell.row?.status === 'Present' && cell.row.payableValue === .5 && !cell.row.checkInTime && !cell.row.checkOutTime && settings.rules?.allowManualHalfDay ? manualHalfDayStatus : cell.row?.status ?? cell.status
          return <SearchSelect disabled={writeDisabled} value={editStatus} onChange={value => updateGridStatus(row.employeeId, date, value)} options={statusOptions} />
        }} emptyText="No employees match this review." ariaLabel="Employee attendance calendar" />
    </Card>
    <BulkUploadProgressModal
      open={saveProgress.open}
      title="Attendance save progress"
      state={saveProgress.state}
      percent={saveProgress.percent}
      summary={saveProgress.summary}
      stage={saveProgress.summary.stage}
      labels={{ total: 'Total cells', completed: 'Processed', saved: 'Saved' }}
      successMessage="Attendance saved successfully."
      successDescription={saveProgress.summary.stage === 'Saved - refresh required' ? 'Attendance was saved. Refresh the review before making more changes.' : 'Attendance changes were saved and the review was refreshed.'}
      errorMessage="Attendance save could not be completed or confirmed."
      onClose={() => setSaveProgress((current) => ({ ...current, open: false }))}
    />
  </div>
}
