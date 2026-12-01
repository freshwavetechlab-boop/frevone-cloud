import { ApartmentOutlined, ReloadOutlined, TeamOutlined } from '@ant-design/icons'
import { Alert, Button } from 'antd'
import { clientChoice } from '../components/ClientOption'
import { usePayrollAgenticPage, usePayrollNativeTool } from '../components/agentic/PayrollAgenticBridge'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PayrollLocationAttendance from '../components/PayrollLocationAttendance'
import SearchSelect from '../components/SearchSelect'
import { useToast, type ToastType } from '../components/ToastProvider'
import { getClientsResult } from '../services/payrollService'
import { getAttendanceGroupsResult } from '../services/leaveAttendanceService'
import type { AttendanceGroup, Client } from '../types/payroll'
import { useAuthSession } from '../components/AuthGate'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { attendancePayrollUrl } from '../utils/payrollAttendanceNavigation'
import type { AttendancePayrollNavigate } from '../components/AttendancePayrollNavigation'
import '../components/PayrollLocationFlow.css'

type AttendanceRouteState = { clientId?: number; period?: string; groupIds?: number[]; employeeIds?: number[]; workLocationId?: number; policyBatchId?: string } | null

const idsFrom = (value?: string | null) => Array.from(new Set((value || '').split(',').map(item => Number(item)).filter(id => Number.isFinite(id) && id > 0)))
const idsFromState = (value: unknown) => Array.isArray(value) ? Array.from(new Set(value.map(item => Number(item)).filter(id => Number.isFinite(id) && id > 0))) : []
const validPeriod = (value?: string | null) => value && /^\d{4}-\d{2}$/.test(value) ? value : ''
const policyBatchKey = (group: AttendanceGroup) => group.policyBatchId?.trim() || `group:${group.id}`
const policyBatchName = (groups: AttendanceGroup[]) => {
  const name = groups[0]?.name || 'Attendance policy'
  return name.replace(/\s+-\s+.+$/i, '').trim() || name
}

export default function PayrollAttendancePage() {
  const assistant = usePayrollNativeTool()
  const session = useAuthSession()
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = scopedClientId > 0 && !session?.user.permissions.includes('settings.manage')
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = location.state as AttendanceRouteState
  const routeContext = useMemo(() => {
    const params = new URLSearchParams(location.search)
    const stateGroupIds = idsFromState(routeState?.groupIds)
    const stateEmployeeIds = idsFromState(routeState?.employeeIds)
    return {
      clientId: assistant?.clientId || Number(routeState?.clientId || params.get('clientId') || 0) || 0,
      period: assistant?.period || validPeriod(routeState?.period || params.get('period')),
      policyBatchId: assistant ? '' : (routeState?.policyBatchId || params.get('policyBatchId') || '').trim(),
      groupIds: assistant ? [] : stateGroupIds.length ? stateGroupIds : idsFrom(params.get('groupIds')),
      employeeIds: assistant?.employeeIds || (stateEmployeeIds.length ? stateEmployeeIds : idsFrom(params.get('employeeIds')))
      , workLocationId: assistant ? 0 : Number(routeState?.workLocationId || params.get('workLocationId') || 0)
    }
  }, [location.search, routeState, assistant?.clientId, assistant?.period, assistant?.employeeIds])
  const [clients, setClients] = useState<Client[]>([])
  const [clientError, setClientError] = useState(''), [clientReload, setClientReload] = useState(0), [clientsLoading, setClientsLoading] = useState(true)
  const [groups, setGroups] = useState<AttendanceGroup[]>([])
  const [clientId, setClientId] = useState(0)
  const [reviewScope, setReviewScope] = useState('')
  const [requestedBatchId, setRequestedBatchId] = useState('')
  const [focusedEmployeeIds, setFocusedEmployeeIds] = useState<number[]>([])
  const [groupsLoaded, setGroupsLoaded] = useState(false)
  const [groupsError, setGroupsError] = useState('')
  const toast = useToast()

  useEffect(() => {
    let activeRequest = true
    setClientError(''); setClientsLoading(true)
    void getClientsResult(true, false, { loader: false, forceRefresh: clientReload > 0 }).then((result) => {
      if (!activeRequest) return
      if (!result.ok) throw Error(result.error || 'Clients could not be loaded.')
      const rows = result.data
      const active = rows.filter(row => row.isActive)
      setClients(active)
      setClientId(current => {
        if (current && active.some(client => client.id === current)) return current
        if (clientScoped) return scopedClientId
        return routeContext.clientId && active.some(client => client.id === routeContext.clientId) ? routeContext.clientId : 0
      })
    }).catch(error => { if (activeRequest) setClientError(error instanceof Error ? error.message : 'Clients could not be loaded.') }).finally(() => { if (activeRequest) setClientsLoading(false) })
    return () => { activeRequest = false }
  }, [clientScoped, routeContext.clientId, scopedClientId, clientReload])

  useEffect(() => {
    if (!routeContext.clientId && !routeContext.period && !routeContext.policyBatchId && !routeContext.groupIds.length && !routeContext.employeeIds.length) return
    if (clientScoped) setClientId(scopedClientId)
    else if (routeContext.clientId) setClientId(routeContext.clientId)
    setFocusedEmployeeIds(routeContext.employeeIds)
    setRequestedBatchId(routeContext.policyBatchId)
    setReviewScope(routeContext.groupIds.length ? `groups:${routeContext.groupIds.join(',')}` : routeContext.policyBatchId ? `batch:${routeContext.policyBatchId}` : '')
  }, [clientScoped, location.key, routeContext.clientId, routeContext.period, routeContext.policyBatchId, routeContext.groupIds, routeContext.employeeIds, scopedClientId])

  useEffect(() => {
    if (!clientId) return
    let activeRequest = true
    setGroupsLoaded(false)
    setGroupsError('')
    setGroups([])
    void getAttendanceGroupsResult(clientId).then(result => {
      if (!activeRequest) return
      if (!result.ok) throw Error(result.error || 'Attendance policies could not be loaded.')
      const rows = result.data
      const active = rows.filter(row => row.isActive)
      setGroups(active)
      setReviewScope(current => {
        const requestedIds = current.startsWith('groups:') ? idsFrom(current.slice(7)) : []
        if (requestedIds.some(id => !active.some(group => group.id === id))) return current
        if (requestedIds.length > 1) return `groups:${requestedIds.join(',')}`
        if (requestedIds.length === 1) return `group:${requestedIds[0]}`
        if (current.startsWith('groups:')) return current
        if (current === 'all' && active.length) return current
        if (current.startsWith('batch:')) return current
        return active.some(group => `group:${group.id}` === current) ? current : active.length ? 'all' : ''
      })
      setGroupsLoaded(true)
    }).catch(() => {
      if (!activeRequest) return
      setGroupsError('Attendance policies could not be loaded. Refresh to try again.')
      setGroupsLoaded(true)
    })
    return () => { activeRequest = false }
  }, [clientId])

  const selectedGroups = useMemo(() => {
    if (reviewScope === 'all') return groups
    if (reviewScope.startsWith('batch:')) {
      const key = reviewScope.slice(6)
      return groups.filter(group => policyBatchKey(group) === key)
    }
    if (reviewScope.startsWith('groups:')) {
      const ids = idsFrom(reviewScope.slice(7))
      if (ids.some(id => !groups.some(group => group.id === id))) return []
      return groups.filter(group => ids.includes(group.id))
    }
    const group = groups.find(row => `group:${row.id}` === reviewScope)
    return group ? [group] : []
  }, [groups, reviewScope])
  const mixedAttendanceModes = new Set(selectedGroups.map(group => group.attendanceMode || 'Legacy')).size > 1
  const selectedGroup = useMemo(() => {
    if (!selectedGroups.length || mixedAttendanceModes) return null
    const focusedIds = focusedEmployeeIds.filter(id => selectedGroups.some(group => group.employeeIds.includes(id)))
    if (selectedGroups.length === 1 && !focusedEmployeeIds.length) return selectedGroups[0]
    const employeeIds = focusedEmployeeIds.length ? focusedIds : Array.from(new Set(selectedGroups.flatMap(group => group.employeeIds)))
    const base = selectedGroups[0]
    return {
      ...base,
      id: 0,
      name: reviewScope === 'all' ? 'All attendance policies' : selectedGroups.length === 1 ? base.name : `${selectedGroups.length} selected policies`,
      workLocationId: selectedGroups.length === 1 ? base.workLocationId : 0,
      workLocationName: selectedGroups.length === 1 ? base.workLocationName : 'Selected locations',
      workWeek: selectedGroups.length === 1 ? base.workWeek : '',
      employeeIds,
      employeeCount: employeeIds.length,
      employeeNames: ''
    }
  }, [focusedEmployeeIds, reviewScope, selectedGroups, mixedAttendanceModes])
  const reviewScopeOptions = useMemo(() => {
    const batchOptions = Array.from(groups.reduce((map, group) => {
      const key = policyBatchKey(group)
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(group)
      return map
    }, new Map<string, AttendanceGroup[]>()).entries())
      .filter(([, rows]) => rows.length > 1)
      .map(([key, rows]) => ({ value: `batch:${key}`, label: `${policyBatchName(rows)} - ${Array.from(new Set(rows.flatMap(row => row.employeeIds))).length} employees` }))
    const allEmployeeCount = Array.from(new Set(groups.flatMap(group => group.employeeIds))).length
    const options = [
      { value: 'all', label: `All attendance policies - ${allEmployeeCount} employees` },
      ...batchOptions,
      ...groups.map(group => ({ value: `group:${group.id}`, label: `${group.name} - ${group.workLocationName || 'Location'}` }))
    ]
    return reviewScope.startsWith('groups:') && selectedGroups.length ? [{ value: reviewScope, label: selectedGroups.length === 1 ? `${selectedGroups[0].name} - ${selectedGroups[0].workLocationName || 'Location'}` : `${selectedGroups.length} selected policies` }, ...options] : options
  }, [groups, reviewScope, selectedGroups])

  const headerClient = <PageHeaderPortal slot="attendance-review-client-controls">
    {!clientScoped && !assistant && <label className="attendance-review-client"><span><TeamOutlined /> Client</span><SearchSelect testId="attendance-client-select" value={clientId || ''} placeholder="Select client" onChange={value => { setClientId(Number(value)); setGroups([]); setGroupsLoaded(false); setReviewScope(''); setRequestedBatchId(''); setFocusedEmployeeIds([]) }} options={clients.map(clientChoice)} /></label>}
  </PageHeaderPortal>
  const clientControl = <label className="attendance-review-field attendance-review-policy"><span><ApartmentOutlined /> Attendance policy</span><SearchSelect testId="attendance-policy-select" value={groupsLoaded && reviewScopeOptions.some(option => option.value === reviewScope) ? reviewScope : ''} placeholder={!clientId ? 'Select client first' : !groupsLoaded ? 'Loading policies...' : 'Select attendance policy'} disabled={!clientId || !groupsLoaded || !groups.length} onChange={value => { setReviewScope(value); setRequestedBatchId(''); setFocusedEmployeeIds([]) }} options={reviewScopeOptions} /></label>
  usePayrollAgenticPage({ clientId, task: 'attendance', period: routeContext.period, onClientChange: id => { setClientId(id); setGroupsLoaded(false); setReviewScope(''); setRequestedBatchId(''); setFocusedEmployeeIds([]) } })
  const onPayrollNavigate: AttendancePayrollNavigate = (step, scope) => {
    if (assistant) { if (step === 'employees') assistant.done(); else void assistant.open({ kind: 'payroll', clientId, period: scope.month, employeeIds: scope.employeeIds || selectedGroup?.employeeIds || [] }); return }
    navigate(attendancePayrollUrl({ clientId, period: scope.month,
    groupIds: selectedGroups.map(group => group.id), employeeIds: scope.employeeIds || selectedGroup?.employeeIds || [], workLocationId: scope.workLocationId,
    policyBatchId: reviewScope.startsWith('batch:') ? reviewScope.slice(6) : routeContext.clientId === clientId && routeContext.groupIds.length === selectedGroups.length && selectedGroups.every(group => routeContext.groupIds.includes(group.id)) ? requestedBatchId : '' }, step))
  }

  if (clientError || clientsLoading) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    {clientError ? <Alert type="error" showIcon message="Clients could not be loaded" description={clientError} action={<Button icon={<ReloadOutlined />} onClick={() => setClientReload(value => value + 1)}>Retry clients</Button>} /> : <p role="status">Loading authorized clients…</p>}
  </section>

  if (!clientId) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    <div className="card attendance-policy-empty attendance-client-empty">
      <div className="attendance-empty-copy"><h3>Select a client to continue</h3><p>{groupsError || 'Choose a client above to load its attendance policies and employees.'}</p></div>
    </div>
  </section>

  if (!groupsLoaded) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    <div className="card attendance-policy-empty">
      <div className="attendance-empty-copy" role="status"><h3>Loading attendance policies</h3><p>Please wait while the selected client configuration is loaded.</p></div>
    </div>
  </section>

  if (!selectedGroup) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    <div className="card attendance-policy-empty">
      <div className="attendance-empty-copy"><h3>{groupsError ? 'Unable to load attendance policies' : mixedAttendanceModes ? 'Select one attendance input mode' : groups.length ? 'Selected attendance policy is unavailable' : 'No attendance policy configured'}</h3><p>{groupsError || (mixedAttendanceModes ? 'These policies use different monthly and date-wise attendance inputs. Select a specific policy above to review and save its employees.' : groups.length ? 'Choose an available attendance policy above to continue.' : 'Create an attendance policy in Settings for the selected client before reviewing attendance.')}</p></div>
    </div>
  </section>

  return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PayrollLocationAttendance key={`${clientId}:${reviewScope}`} clientId={clientId} group={selectedGroup} groupIds={selectedGroups.map(group => group.id)}
      policyBatchId={reviewScope.startsWith('batch:') ? reviewScope.slice(6) : routeContext.clientId === clientId && routeContext.groupIds.length === selectedGroups.length && selectedGroups.every(group => routeContext.groupIds.includes(group.id)) ? requestedBatchId : ''}
      reviewMonth={routeContext.period} initialLocationId={routeContext.workLocationId} clientControl={clientControl} onPayrollNavigate={onPayrollNavigate} onMessage={(message, type: ToastType = 'success') => toast(message, type)} />
  </section>
}
