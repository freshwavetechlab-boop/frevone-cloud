import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Badge, Button, Drawer, Pagination, Tag, Tooltip } from 'antd'
import { BellOutlined, ClockCircleOutlined, DollarOutlined, ExclamationCircleOutlined, EyeOutlined, LogoutOutlined, ReloadOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import DataTable, { type Column } from './DataTable'
import EmployeeResignationAction from './EmployeeResignationAction'
import { notifyEmployeeMasterSaved, onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { canReadPayrollInactivity, getPayrollInactivity, payrollInactivityMatchesScope, payrollInactivityScope } from '../services/payrollInactivityService'
import type { PayrollInactivityItem, PayrollInactivityKind, PayrollInactivityPage, PayrollInactivityReference } from '../services/payrollInactivityService'
import './PayrollInactivityNotifications.css'

type Filter = PayrollInactivityKind | 'All'
type Query = { kind: Filter; offset: number }
type Summary = Pick<PayrollInactivityPage, 'asOfDate' | 'thresholdDays' | 'payrollGapCount' | 'neverRunCount'>
const pageSize = 25
const referenceLabels: Record<PayrollInactivityReference, string> = { Payroll: 'Payroll through', JoiningDate: 'Joining date', CreatedAt: 'Employee created', RehireDate: 'Rejoining date' }
const dateLabel = (value: string | null | undefined) => value ? new Date(value + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not available'
const monthLabel = (value: string | null) => value ? new Date(value + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : 'Never run'
const summaryOf = (page: PayrollInactivityPage): Summary => ({ asOfDate: page.asOfDate, thresholdDays: page.thresholdDays, payrollGapCount: page.payrollGapCount, neverRunCount: page.neverRunCount })
const employeeRoute = (item: PayrollInactivityItem) => {
  const fallback = `/employees/master?clientId=${item.clientId}&employeeId=${item.employeeId}`
  try {
    const route = new URL(item.employeeRoute, window.location.origin)
    return route.origin === window.location.origin && route.pathname === '/employees/master'
      && Number(route.searchParams.get('clientId')) === item.clientId && Number(route.searchParams.get('employeeId')) === item.employeeId
      ? route.pathname + route.search : fallback
  } catch { return fallback }
}

export default function PayrollInactivityNotifications() {
  const session = useAuthSession(), navigate = useNavigate()
  // This bell covers every permitted client, independently of the active workspace picker.
  const user = session?.originalUser ?? session?.user
  const allowed = canReadPayrollInactivity(user), scope = payrollInactivityScope(user)
  const canResign = Boolean(user?.permissions.some(permission => permission.toLowerCase() === 'employees.manage'))
  const [open, setOpen] = useState(false), [query, setQuery] = useState<Query>({ kind: 'All', offset: 0 })
  const [summaryFeed, setSummaryFeed] = useState<{ scope: string; value: Summary } | null>(null)
  const [pageFeed, setPageFeed] = useState<{ scope: string; query: Query; value: PayrollInactivityPage } | null>(null)
  const [errorFeed, setErrorFeed] = useState<{ scope: string; message: string } | null>(null)
  const [countError, setCountError] = useState<{ scope: string; message: string } | null>(null)
  const [loading, setLoading] = useState(false), [countLoading, setCountLoading] = useState(false)
  const [resigning, setResigning] = useState<{ scope: string; item: PayrollInactivityItem } | null>(null)
  const currentScope = useRef(scope); currentScope.current = scope
  const view = useRef({ open, query }); view.current = { open, query }
  const badgeRequest = useRef<AbortController | null>(null), pageRequest = useRef<AbortController | null>(null)
  const badgeGeneration = useRef(0), pageGeneration = useRef(0), countGeneration = useRef(0)
  const refreshTimer = useRef<ReturnType<typeof window.setTimeout> | null>(null)

  const loadBadge = useCallback(async () => {
    if (!allowed || !user) return
    badgeRequest.current?.abort()
    const controller = new AbortController(); badgeRequest.current = controller
    const attempt = ++badgeGeneration.current, countAttempt = ++countGeneration.current
    setCountLoading(true)
    try {
      const response = await getPayrollInactivity({ limit: 1 }, { signal: controller.signal })
      if (controller.signal.aborted || attempt !== badgeGeneration.current || currentScope.current !== scope) return
      if (!response.ok || !payrollInactivityMatchesScope(response.data, user)) {
        if (countAttempt === countGeneration.current) { setSummaryFeed(null); setCountError({ scope, message: response.error || 'Payroll notifications could not be refreshed.' }) }
        if (response.status === 401 || response.status === 403) setPageFeed(null)
        return
      }
      if (countAttempt === countGeneration.current) { setSummaryFeed({ scope, value: summaryOf(response.data) }); setCountError(null) }
    } finally {
      if (attempt === badgeGeneration.current && currentScope.current === scope) { badgeRequest.current = null; setCountLoading(false) }
    }
  }, [allowed, scope])

  const loadPage = useCallback(async (requested: Query) => {
    if (!allowed || !user) return
    // The page returns the same summary as the badge. Do not run both full scans together.
    badgeGeneration.current++; badgeRequest.current?.abort(); badgeRequest.current = null
    setCountLoading(false)
    pageRequest.current?.abort()
    const controller = new AbortController(); pageRequest.current = controller
    const attempt = ++pageGeneration.current, countAttempt = ++countGeneration.current
    setLoading(true); setErrorFeed(null)
    try {
      const response = await getPayrollInactivity({ offset: requested.offset, limit: pageSize, kind: requested.kind === 'All' ? undefined : requested.kind }, { signal: controller.signal })
      if (controller.signal.aborted || attempt !== pageGeneration.current || currentScope.current !== scope) return
      if (!response.ok || !payrollInactivityMatchesScope(response.data, user)) {
        setPageFeed(null); setErrorFeed({ scope, message: response.error || 'Payroll notifications could not be loaded.' })
        if (response.status === 401 || response.status === 403) setSummaryFeed(null)
        return
      }
      if (countAttempt === countGeneration.current) { setSummaryFeed({ scope, value: summaryOf(response.data) }); setCountError(null) }
      const lastOffset = Math.max(0, Math.ceil(response.data.total / pageSize) - 1) * pageSize
      if (requested.offset > lastOffset) { setPageFeed(null); setQuery(current => current.kind === requested.kind && current.offset === requested.offset ? { ...current, offset: lastOffset } : current); return }
      setPageFeed({ scope, query: requested, value: response.data })
    } finally {
      if (attempt === pageGeneration.current && currentScope.current === scope) { pageRequest.current = null; setLoading(false) }
    }
  }, [allowed, scope])

  const refresh = useCallback(() => {
    if (view.current.open) void loadPage(view.current.query)
    else void loadBadge()
  }, [loadBadge, loadPage])
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null
      if (view.current.open && document.visibilityState !== 'hidden') refresh()
    }, 200)
  }, [refresh])
  const selectFilter = (kind: Filter) => setQuery(current => current.kind === kind && current.offset === 0 ? current : { kind, offset: 0 })
  useEffect(() => {
    badgeGeneration.current++; pageGeneration.current++; countGeneration.current++
    badgeRequest.current?.abort(); pageRequest.current?.abort()
    setOpen(false); setResigning(null); setQuery({ kind: 'All', offset: 0 }); setSummaryFeed(null); setPageFeed(null); setErrorFeed(null); setCountError(null)
    setLoading(false); setCountLoading(false)
    if (allowed) void loadBadge()
    return () => { badgeGeneration.current++; pageGeneration.current++; countGeneration.current++; badgeRequest.current?.abort(); pageRequest.current?.abort() }
  }, [scope, allowed, loadBadge])
  useEffect(() => {
    if (open && allowed) void loadPage(query)
    else { pageGeneration.current++; pageRequest.current?.abort(); setLoading(false) }
  }, [open, query, allowed, loadPage])
  useEffect(() => {
    if (!allowed) return
    // Opening the drawer fetches current data. Do not poll while it is open or closed.
    const refreshOpenDrawer = () => { if (view.current.open) scheduleRefresh() }
    const stopMaster = onEmployeeMasterSaved(0, refreshOpenDrawer)
    return () => {
      stopMaster()
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
    }
  }, [allowed, scheduleRefresh])

  if (!allowed) return null
  const summary = summaryFeed?.scope === scope ? summaryFeed.value : null
  const page = pageFeed?.scope === scope && pageFeed.query.kind === query.kind && pageFeed.query.offset === query.offset ? pageFeed.value : null
  const total = summary ? summary.payrollGapCount + summary.neverRunCount : 0
  const filteredTotal = page?.total ?? (summary ? query.kind === 'All' ? total : query.kind === 'PayrollGap' ? summary.payrollGapCount : summary.neverRunCount : 0)
  const error = errorFeed?.scope === scope ? errorFeed.message : ''
  const badgeError = countError?.scope === scope ? countError.message : ''
  const selected = resigning?.scope === scope && canResign ? resigning.item : null
  const columns: Column<PayrollInactivityItem>[] = [
    { key: 'employeeName', label: 'Employee', width: 210, sortable: false, filterable: false, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <div className="payroll-inactivity-identity"><strong>{row.employeeName || row.employeeCode}</strong><span>{row.employeeCode}</span></div>, wrap: true },
    { key: 'clientName', label: 'Client / location', width: 205, sortable: false, filterable: false, render: row => <div className="payroll-inactivity-identity"><strong>{row.clientName}</strong><span>{row.workLocation || 'Location not supplied'}</span></div>, wrap: true },
    { key: 'kind', label: 'Reason', width: 195, sortable: false, filterable: false, render: row => <div className="payroll-inactivity-reason"><Tag color={row.kind === 'PayrollGap' ? 'red' : 'gold'}>{row.kind === 'PayrollGap' ? 'Payroll gap' : 'Never run'}</Tag><span>{row.kind === 'PayrollGap' ? `Last payroll: ${monthLabel(row.lastPayrollMonth)}` : 'No payroll recorded'}</span></div>, wrap: true },
    { key: 'referenceDate', label: 'Counted from', width: 170, sortable: false, filterable: false, render: row => <div className="payroll-inactivity-identity"><strong>{dateLabel(row.referenceDate)}</strong><span>{referenceLabels[row.referenceSource]}</span></div>, wrap: true },
    { key: 'daysWithoutPayroll', label: 'Days', width: 90, sortable: false, filterable: false, render: row => <span className={`payroll-inactivity-days is-${row.kind}`}><b>{row.daysWithoutPayroll}</b><small>days</small></span> },
  ]
  const openEmployee = (item: PayrollInactivityItem) => { setOpen(false); navigate(employeeRoute(item)) }
  return <>
    <Tooltip title={badgeError || `Payroll inactivity${summary ? ` · ${total} employees` : ''}`}>
      <Badge count={badgeError ? '!' : total} overflowCount={999} color={badgeError ? '#d59120' : '#e34d66'} offset={[-2, 2]}>
        <Button className="topbar-icon-btn payroll-inactivity-trigger" aria-label={`Payroll inactivity notifications${badgeError ? ' unavailable; open to retry' : summary ? ` (${total})` : ''}`}
          aria-haspopup="dialog" aria-expanded={open} onClick={() => { if (!open) { setQuery({ kind: 'All', offset: 0 }); setOpen(true) } }}>
          <BellOutlined /><DollarOutlined className="payroll-inactivity-currency" />
        </Button>
      </Badge>
    </Tooltip>
    <Drawer className="payroll-inactivity-drawer" open={open} width="min(1160px,100vw)" onClose={() => { if (!selected) setOpen(false) }}
      closable={!selected} maskClosable={!selected} keyboard={!selected} destroyOnClose
      title={<div className="payroll-inactivity-heading"><span><BellOutlined /> Payroll reminders</span><strong>Employees to review</strong></div>}
      extra={<Button icon={<ReloadOutlined />} loading={loading || countLoading} onClick={refresh} disabled={Boolean(selected)}>Refresh</Button>}
      footer={<div className="payroll-inactivity-footer"><span>{summary ? `${filteredTotal} ${query.kind === 'All' ? 'employees' : query.kind === 'PayrollGap' ? 'with payroll gaps' : 'with no payroll'}` : 'Current permitted clients'}{summary?.asOfDate && <small>As of {dateLabel(summary.asOfDate)}</small>}</span>
        <Pagination size="small" current={Math.min(Math.floor(query.offset / pageSize) + 1, Math.max(1, Math.ceil(filteredTotal / pageSize)))} pageSize={pageSize} total={filteredTotal} showSizeChanger={false} disabled={loading || !page} onChange={value => setQuery(current => current.offset === (value - 1) * pageSize ? current : { ...current, offset: (value - 1) * pageSize })} /></div>}>
      <div className="payroll-inactivity-summary" aria-label="Filter payroll reminders">
        <button className={`is-all${query.kind === 'All' ? ' is-selected' : ''}`} aria-pressed={query.kind === 'All'} onClick={() => selectFilter('All')}><span><BellOutlined /> All reminders</span><strong>{summary ? total : '—'}</strong><small>65+ days without payroll</small></button>
        <button className={`is-gap${query.kind === 'PayrollGap' ? ' is-selected' : ''}`} aria-pressed={query.kind === 'PayrollGap'} onClick={() => selectFilter('PayrollGap')}><span><ExclamationCircleOutlined /> Payroll gap</span><strong>{summary?.payrollGapCount ?? '—'}</strong><small>Previous payroll exists</small></button>
        <button className={`is-never${query.kind === 'NeverRun' ? ' is-selected' : ''}`} aria-pressed={query.kind === 'NeverRun'} onClick={() => selectFilter('NeverRun')}><span><ClockCircleOutlined /> Never run</span><strong>{summary?.neverRunCount ?? '—'}</strong><small>No payroll since joining / creation</small></button>
      </div>
      <p className="payroll-inactivity-context">Active employees across your permitted clients. Dates use payroll periods, joining or rejoining dates, with employee creation used when joining is missing.</p>
      {(error || badgeError) && <Alert showIcon type="warning" message={error || badgeError} action={<Button size="small" disabled={loading} onClick={refresh}>Retry</Button>} />}
      <div className="payroll-inactivity-table">
        <DataTable<PayrollInactivityItem> key={`${scope}:${query.kind}:${query.offset}`} title="Current page" rows={page?.items || []} columns={columns} getRowId={row => row.employeeId}
          hideSearch hideExport fillHeight pageSizeOptions={[pageSize]} loading={loading} emptyText={loading ? 'Loading payroll reminders...' : error ? 'Refresh to load payroll reminders.' : 'No employees need review in this category'}
          rowClassName={row => row.kind === 'PayrollGap' ? 'payroll-inactivity-row-gap' : 'payroll-inactivity-row-never'} actionsWidth={canResign ? 206 : 130}
          actions={row => <><Button size="small" icon={<EyeOutlined />} onClick={() => openEmployee(row)}>View employee</Button>{canResign && <Button size="small" danger icon={<LogoutOutlined />} onClick={() => setResigning({ scope, item: row })}>Resign</Button>}</>} />
      </div>
    </Drawer>
    {selected && <EmployeeResignationAction key={`${scope}:${selected.employeeId}`} hideTrigger open clientId={selected.clientId}
      employees={[{ id: selected.employeeId, employeeCode: selected.employeeCode, name: selected.employeeName }]}
      onOpenChange={value => { if (!value) setResigning(null) }} onSaved={() => {
        setResigning(null); notifyEmployeeMasterSaved(selected.clientId)
        // Reload the server's eligibility; future last-working dates must stay visible until effective.
        if (currentScope.current === scope) scheduleRefresh()
      }} />}
  </>
}
