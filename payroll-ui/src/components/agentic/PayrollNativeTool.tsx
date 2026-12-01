import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { ArrowLeftOutlined, CheckOutlined, ReloadOutlined } from '@ant-design/icons'
import { PageHeaderPortalScope } from '../layout/AppPageHeader'
import { PayrollNativeToolContext, type PayrollNativeState } from './PayrollAgenticBridge'
import { getJsonResult } from '../../services/apiClient'
import type { Client, Setup, WorkLocation } from '../../types/payroll'
import type { PayrollToolReceipt, PayrollToolRequest } from '../../utils/payrollAgentic'
import { scopeSalaryTemplates } from '../../utils/salaryTemplateContext'
const EmployeePage = lazy(() => import('../../pages/EmployeePage'))
const AttendancePage = lazy(() => import('../../pages/PayrollAttendancePage'))
const PayRunsPanel = lazy(() => import('../PayRunsPanel'))
const LocationRules = lazy(() => import('../LocationSalaryRulesEditor'))
const Simulation = lazy(() => import('../PayrollSimulation'))
const Shifts = lazy(() => import('../AttendanceShiftsManager'))
const Holidays = lazy(() => import('../HolidayManager'))
type Props = { request: PayrollToolRequest; client: Client; onDone: (receipt: PayrollToolReceipt) => void; onNested: (request: PayrollToolRequest) => Promise<PayrollToolReceipt> }
const title = { 'location-rules': 'Location salary rules', employees: 'Employee bulk tools', attendance: 'Attendance review', payroll: 'Payroll run and review', simulation: 'Salary simulator', shifts: 'Shift master', holidays: 'Holidays' }
const slots = ['employees', 'attendance-review', 'regular-payroll', 'attendance-settings', 'salary-templates'].flatMap(name => ['client-controls', 'view-controls', 'page-controls', 'navigation-controls'].map(slot => `${name}-${slot}`))
/** Native grids retain their own save/review handlers; no route or API is replaced. */
export default function PayrollNativeTool({ request, client, onDone, onNested }: Props) {
  const prefix = useId(), [data, setData] = useState<{ setup: Setup; locations: WorkLocation[] } | null>(null)
  const [error, setError] = useState(''), [revision, setRevision] = useState(0), [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false), [saved, setSaved] = useState(false)
  const [nativeState, setNativeState] = useState<PayrollNativeState>({})
  const nativeStates = useRef(new Map<symbol, PayrollNativeState>())
  const reportState = useCallback((state: PayrollNativeState, owner: symbol) => {
    if (state.busy || state.dirty || state.locked) nativeStates.current.set(owner, state)
    else nativeStates.current.delete(owner)
    const states = [...nativeStates.current.values()]
    const next = { busy: states.some(row => row.busy), dirty: states.some(row => row.dirty), locked: states.some(row => row.locked) }
    setNativeState(previous => previous.busy === next.busy && previous.dirty === next.dirty && previous.locked === next.locked ? previous : next)
  }, [])
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (!['location-rules', 'simulation'].includes(request.kind)) return
    let live = true
    setData(null); setError('')
    void Promise.all([getJsonResult<Setup | null>('/api/setup', null, { loader: false, toast: false }), getJsonResult<WorkLocation[]>('/api/work-locations', [], { loader: false, toast: false })]).then(([setup, locations]) => {
      if (!live) return
      if (!setup.ok || !setup.data || !locations.ok) { setError(setup.error || locations.error || 'Saved payroll references could not be loaded.'); return }
      setData({ setup: setup.data, locations: locations.data.filter(row => row.clientId === request.clientId) })
    }).catch(problem => { if (live) setError(problem instanceof Error ? problem.message : 'References could not be loaded.') })
    return () => { live = false }
  }, [request.clientId, request.kind, revision])
  const done = (checked = false) => {
    if (saving || nativeState.busy || nativeState.locked || (dirty || nativeState.dirty) && !window.confirm('Leave the unsaved changes in this tool?')) return
    onDone({ checked: saved || checked, message: saved ? `${title[request.kind]} saved using the existing controls. Readiness will be checked again.` : `${title[request.kind]} review closed. Saved records will be checked again; no completion has been assumed.` })
  }
  const template = data && scopeSalaryTemplates(data.setup.salaryStructures, request.clientId).find(row => row.id === request.templateId)
  const scope = { ...request, done: () => done(), open: onNested, reportState }
  const cannotLeave = saving || nativeState.busy || nativeState.locked
  return <PayrollNativeToolContext.Provider value={scope}><PageHeaderPortalScope value={prefix}>
    <section className="payroll-agentic-native" aria-label={title[request.kind]}>
      <header className="payroll-agentic-native-heading"><div><strong>{title[request.kind]}</strong><small>{client.name} · {request.period}</small></div><Button icon={<ArrowLeftOutlined />} disabled={cannotLeave} onClick={() => done()}>Back to assistant</Button></header>
      {nativeState.locked && <small role="status">Finish or close the current review using its controls before returning to the assistant.</small>}
      <div className="payroll-agentic-native-controls">{slots.map(slot => <span key={slot} id={`${prefix}:${slot}`} />)}</div>
      <div className="payroll-agentic-native-body"><Suspense fallback={<Spin tip="Opening existing controls…" />}>
        {error ? <Alert showIcon type="error" message={error} action={<Button icon={<ReloadOutlined />} onClick={() => setRevision(value => value + 1)}>Retry</Button>} />
          : request.kind === 'employees' ? <EmployeePage key={`${request.clientId}:${request.action}`} />
            : request.kind === 'attendance' ? <AttendancePage />
              : request.kind === 'payroll' ? <PayRunsPanel />
                : request.kind === 'shifts' ? <Shifts clientId={request.clientId} clientName={client.name} />
                  : request.kind === 'holidays' ? <Holidays clientId={request.clientId} onMessage={message => { if (mounted.current) setError(/failed|error/i.test(message) ? message : '') }} />
                    : !data ? <Spin tip="Checking saved template…" />
                      : !template ? <Alert type="warning" message="This salary template is no longer available for the selected client. Return to the assistant and choose the current template." />
                        : request.kind === 'location-rules' ? <LocationRules clientId={request.clientId} locations={data.locations} components={data.setup.salaryComponents} templates={data.setup.salaryStructures} templateId={String(template.id)} templateLines={template.lines} componentIds={template.lines.map(row => row.componentId)} initialComponentIds={request.componentIds} onDirtyChange={setDirty} onBusyChange={setSaving} onSaved={() => { setSaved(true); setDirty(false) }} />
                          : <Simulation template={template} components={data.setup.salaryComponents} clients={[client]} fixedClientId={client.id} initialMonth={request.period} preferEmployeeSalary onClose={() => done()} />}
      </Suspense></div>
      <footer><Button type="primary" icon={<CheckOutlined />} disabled={cannotLeave} onClick={() => done()}>Return and check saved data</Button></footer>
    </section>
  </PageHeaderPortalScope></PayrollNativeToolContext.Provider>
}
