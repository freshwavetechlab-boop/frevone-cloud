import ViewMenu from '../components/ViewMenu'
import { clientChoice } from '../components/ClientOption'
import { usePayrollAgenticPage } from '../components/agentic/PayrollAgenticBridge'
import { useCallback, useEffect, useRef, useState } from 'react'
import ClLwpPolicySimulator from '../components/ClLwpPolicySimulator'
import AttendanceSettingsForm from '../components/AttendanceSettingsForm'
import AttendanceShiftsManager from '../components/AttendanceShiftsManager'
import AttendanceGroupsManager from '../components/AttendanceGroupsManager'
import GeoFenceManager from '../components/GeoFenceManager'
import HolidayManager from '../components/HolidayManager'
import LeaveBalanceImportManager from '../components/LeaveBalanceImportManager'
import LeaveTypesManager from '../components/LeaveTypesManager'
import SearchSelect from '../components/SearchSelect'
import { useToast } from '../components/ToastProvider'
import { getClientsResult } from '../services/payrollService'
import type { Client } from '../types/payroll'
import { useAuthSession } from '../components/AuthGate'
import { useSearchParams } from 'react-router-dom'
import { RecruitmentViewContext, useSessionPreference, type RecruitmentView } from '../hooks/useRecruitmentPreferences'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { Alert, Button } from 'antd'
import './AttendanceSettingsWorkspace.css'

export type LeaveAttendanceMenu = 'Attendance Policies' | 'Shift Master' | 'Leave Types' | 'Holiday' | 'Attendance' | 'Geo-Fencing' | 'Import Balance'

export default function LeaveAttendancePage({ activeMenu }: { activeMenu: LeaveAttendanceMenu; onSelectMenu: (menu: LeaveAttendanceMenu) => void }) {
  const toast = useToast()
  const session = useAuthSession()
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = scopedClientId > 0
  const [clients, setClients] = useState<Client[]>([])
  const [clientError, setClientError] = useState(''), [clientReload, setClientReload] = useState(0), [clientsLoading, setClientsLoading] = useState(true)
  const [searchParams, setSearchParams] = useSearchParams()
  const [clientId, setClientId] = useSessionPreference(`attendance.settings.client:${session?.user.id}`, 0)
  const [view, setView] = useSessionPreference<RecruitmentView>(`attendance.settings.view:${session?.user.id}:${clientId}:${activeMenu}`, 'Table')
  const [contentRevision, setContentRevision] = useState(0)
  const currentClient = useRef(clientId); currentClient.current = clientId
  const refreshSavedSettings = useCallback(() => {
    if (currentClient.current === clientId) setContentRevision(value => value + 1)
  }, [clientId])
  const requestedEmployeeId = Number(searchParams.get('employeeId'))
  const linkedEmployeeId = searchParams.get('source') === 'employee-links' && Number.isSafeInteger(requestedEmployeeId) && requestedEmployeeId > 0 && Number(searchParams.get('clientId')) === clientId ? requestedEmployeeId : 0
  const clearEmployeeLink = () => { const next = new URLSearchParams(searchParams); next.delete('employeeId'); next.delete('employeeLink'); next.delete('source'); setSearchParams(next, { replace: true }) }
  const changeClient = (nextClientId: number) => {
    setClientId(nextClientId)
    if (searchParams.get('source') === 'employee-links') {
      const next = new URLSearchParams(searchParams)
      next.set('clientId', String(nextClientId)); next.delete('employeeId'); next.delete('employeeLink'); next.delete('source')
      setSearchParams(next, { replace: true })
    }
  }
  useEffect(() => { const requested = Number(searchParams.get('clientId')); if (requested > 0 && clients.some(c => c.id === requested) && (!clientScoped || requested === scopedClientId)) setClientId(requested) }, [searchParams, clients, clientScoped, scopedClientId])

  useEffect(() => {
    let live = true; setClientsLoading(true); setClientError('')
    void getClientsResult(true, false, { loader: false, forceRefresh: clientReload > 0 }).then(result => {
      if (!live) return
      if (!result.ok) throw Error(result.error || 'Clients could not be loaded.')
      const rows = result.data
      const active = rows.filter(row => row.isActive)
      setClients(active)
      setClientId(current => clientScoped ? scopedClientId : current || active[0]?.id || 0)
    }).catch(error => { if (live) setClientError(error instanceof Error ? error.message : 'Clients could not be loaded.') }).finally(() => { if (live) setClientsLoading(false) })
    return () => { live = false }
  }, [clientScoped, scopedClientId, clientReload])

  usePayrollAgenticPage({ clientId, task: activeMenu === 'Leave Types' ? 'leave-policy' : activeMenu === 'Shift Master' ? 'shifts' : activeMenu === 'Holiday' ? 'holidays' : 'attendance-policy', onClientChange: changeClient, refresh: refreshSavedSettings })
  if (clientError) return <Alert type="error" showIcon message="Client list unavailable" description={clientError} action={<Button onClick={() => setClientReload(value => value + 1)}>Retry clients</Button>} />
  if (clientsLoading && !clients.length) return <p role="status">Loading authorized clients…</p>
  if (!clientId) return <section className="leave-attendance empty-state"><div><span className="eyebrow purple">Leave & Attendance</span><h3>No active client</h3><p>Create an active client before configuring Leave & Attendance.</p></div></section>

  const showMessage = (text: string) => toast(text, /error|unable|failed|required|resolve|select|cannot|must|invalid|at least/i.test(text) ? 'error' : 'success')
  const clientFilter = clientScoped ? null : <PageHeaderPortal slot="attendance-settings-client-controls"><SearchSelect testId="attendance-client" value={clientId} onChange={value => changeClient(Number(value))} options={clients.map(clientChoice)} /></PageHeaderPortal>
  const content = activeMenu === 'Shift Master' ? <AttendanceShiftsManager clientId={clientId} clientName={clients.find(client => client.id === clientId)?.name || ''} /> : activeMenu === 'Attendance Policies' ? <AttendanceGroupsManager fixedClientId={clientId} linkedEmployeeId={linkedEmployeeId} onMessage={showMessage} /> : activeMenu === 'Leave Types' ? <LeaveTypesManager clientId={clientId} onMessage={showMessage} /> : activeMenu === 'Holiday' ? <HolidayManager clientId={clientId} onMessage={showMessage} /> : activeMenu === 'Attendance' ? <AttendanceSettingsForm clientId={clientId} onSaved={showMessage} /> : activeMenu === 'Geo-Fencing' ? <GeoFenceManager clients={clients} clientId={clientId} fixedClientId={clientId} linkedEmployeeId={linkedEmployeeId} onClientChange={changeClient} onMessage={showMessage} /> : <LeaveBalanceImportManager clientId={clientId} onMessage={showMessage} />

  const recordList = !['Attendance', 'Import Balance'].includes(activeMenu)
  return <RecruitmentViewContext.Provider value={{ view: linkedEmployeeId ? 'Table' : view, scope: `${session?.user.id}:${clientId}${linkedEmployeeId ? `:employee-link:${linkedEmployeeId}` : ''}`, namespace: 'attendance.settings.ui' }}><section className={recordList ? 'leave-attendance attendance-settings-record-page recruitment-monitor-page recruitment-experience recruitment-viewport' : 'leave-attendance'}>{clientFilter}{linkedEmployeeId > 0 && <Alert type="info" showIcon message={`Linked records for employee #${linkedEmployeeId}`} action={<Button size="small" onClick={clearEmployeeLink}>Show all</Button>} />}{activeMenu === 'Attendance Policies' && <ClLwpPolicySimulator key={`${session?.user.id}:${clientId}`} clientId={clientId} />}{recordList && !linkedEmployeeId && <PageHeaderPortal slot="attendance-settings-view-controls"><ViewMenu value={view} options={[{ label: 'Card view', value: 'Cards' }, { label: 'Table view', value: 'Table' }]} onChange={value => setView(value as RecruitmentView)} /></PageHeaderPortal>}<div key={`${activeMenu}:${clientId}:${linkedEmployeeId}:${contentRevision}`} style={{ display: 'contents' }}>{content}</div></section></RecruitmentViewContext.Provider>
}
