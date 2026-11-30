import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftOutlined, EyeOutlined, ReloadOutlined } from '@ant-design/icons'
import { Button, Select } from 'antd'
import DataTable from './components/DataTable'
import { deletePayRun, getClients, getPayRun, getPayRuns, recordPayRunPayments } from './services/payrollService'
import type { Client, PayRun } from './types/payroll'
import { money } from './utils/salary'
import './PayHistory.css'
import PayrollLocationPayslips from './components/PayrollLocationPayslips'
import { PageHeaderPortal } from './components/layout/AppPageHeader'
import { useAuthSession } from './components/AuthGate'
import { clientSelectProps } from './components/ClientOption'
import { useSessionPreference } from './hooks/useRecruitmentPreferences'

export default function PayHistory() {
  const session = useAuthSession()
  const fixedClientId = Number(session?.user.clientId || 0)
  const clientScoped = fixedClientId > 0 && !session?.user.permissions.includes('settings.manage')
  const [savedClientId, setSavedClientId] = useSessionPreference(`payroll.history:${session?.user.id}:client`, 0)
  const clientId = clientScoped ? fixedClientId : savedClientId
  const [runs, setRuns] = useState<PayRun[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [selected, setSelected] = useState<PayRun | null>(null)
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10))
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [openingId, setOpeningId] = useState(0)
  const loadSequence = useRef(0), openSequence = useRef(0), activeClient = useRef(clientId)
  activeClient.current = clientId
  const load = () => {
    const request = ++loadSequence.current
    setLoading(true)
    void Promise.allSettled([getPayRuns(), getClients(true)]).then(([nextRuns, nextClients]) => {
      if (loadSequence.current !== request) return
      if (nextRuns.status === 'fulfilled') setRuns(nextRuns.value)
      else setMessage('Pay history could not be loaded. Refresh to try again.')
      if (nextClients.status === 'fulfilled') setClients(nextClients.value)
    }).catch(() => { if (loadSequence.current === request) setMessage('Pay history could not be loaded. Refresh to try again.') })
      .finally(() => { if (loadSequence.current === request) setLoading(false) })
  }

  useEffect(() => { load(); return () => { loadSequence.current += 1; openSequence.current += 1 } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const clientOptions = useMemo(() => {
    const choices = new Map(clients.map(client => [client.id, { value: client.id, label: client.name, code: client.code, kind: 'client' as const, logoDataUrl: client.logoDataUrl || undefined }]))
    // Saved runs remain discoverable when their client has since become inactive.
    for (const run of runs) if (!choices.has(run.clientId)) choices.set(run.clientId, { value: run.clientId, label: run.clientName, code: '', kind: 'client', logoDataUrl: undefined })
    return [{ value: 0, label: 'All clients', code: '' }, ...[...choices.values()].sort((a, b) => a.label.localeCompare(b.label))
      .map(choice => ({ ...choice, available: runs.some(run => run.clientId === choice.value) }))]
  }, [clients, runs])
  const visibleRuns = useMemo(() => runs.filter(run => !clientId || run.clientId === clientId), [clientId, runs])
  const changeClient = (value: number) => {
    openSequence.current += 1; setOpeningId(0)
    setSavedClientId(value); setSelected(null); setSelectedIds([]); setMessage('')
  }

  const open = async (run: PayRun) => {
    if (activeClient.current && activeClient.current !== run.clientId) return
    const request = ++openSequence.current
    setOpeningId(run.id)
    try {
      const detail = await getPayRun(run.id)
      if (openSequence.current !== request) return
      if (!detail) { setMessage('This saved run could not be opened. Refresh pay history and try again.'); return }
      if (detail.id !== run.id || detail.clientId !== run.clientId || activeClient.current && detail.clientId !== activeClient.current) return
      setSelected(detail)
      setSelectedIds(detail.employees.filter(employee => !employee.isSkipped && employee.paymentStatus !== 'Paid').map(employee => employee.employeeId))
      setMessage('')
    } catch { if (openSequence.current === request) setMessage('This saved run could not be opened. Refresh pay history and try again.') }
    finally { if (openSequence.current === request) setOpeningId(0) }
  }

  const unpaid = selected?.employees.filter(employee => !employee.isSkipped && employee.paymentStatus !== 'Paid') ?? []
  const paymentTotal = useMemo(() => unpaid.filter(employee => selectedIds.includes(employee.employeeId)).reduce((sum, employee) => sum + employee.netPay, 0), [unpaid, selectedIds])
  const canRecord = selected?.status === 'Approved' || selected?.status === 'Partially Paid'
  const toggle = (id: number) => setSelectedIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])

  const record = async () => {
    if (!selected || !selectedIds.length || paymentTotal <= 0) return
    setBusy(true)
    const response = await recordPayRunPayments(selected.id, { employeeIds: selectedIds, paymentDate })
    setBusy(false)
    if (!response.ok || !response.data) {
      setMessage('Unable to record payment. Check your payment permission and selected employees.')
      return
    }
    setSelected(response.data)
    setSelectedIds(response.data.employees.filter(employee => !employee.isSkipped && employee.paymentStatus !== 'Paid').map(employee => employee.employeeId))
    setMessage('Payment recorded successfully.')
    load()
  }

  const hardDelete = async () => {
    if (!selected || !window.confirm(`Hard delete payroll run for ${selected.clientName} - ${selected.payPeriod}?`)) return
    setBusy(true)
    const response = await deletePayRun(selected.id)
    setBusy(false)
    if (!response.ok) {
      setMessage(response.error || 'Unable to hard delete payroll run.')
      return
    }
    setSelected(null)
    setSelectedIds([])
    setMessage('Payroll run hard deleted.')
    load()
  }

  const headerControls = <>
    <PageHeaderPortal slot="pay-history-client-controls">{!clientScoped && <label className="pay-history-client"><span>Client</span><Select aria-label="Pay history client" className="app-search-select" value={clientId} disabled={busy} onChange={value => changeClient(Number(value))} {...clientSelectProps(clientOptions)} /></label>}</PageHeaderPortal>
    <PageHeaderPortal slot="pay-history-page-controls"><div className="pay-history-header-actions">
      {selected && <><Button icon={<ArrowLeftOutlined />} disabled={busy} onClick={() => { openSequence.current += 1; setSelected(null); setSelectedIds([]); setMessage('') }}>Back to history</Button><PayrollLocationPayslips key={selected.id} run={selected} /></>}
      <Button icon={<ReloadOutlined />} loading={loading || !!openingId} disabled={busy} onClick={() => { load(); if (selected) void open(selected) }}>Refresh</Button>
      {selected && <Button danger disabled={busy} onClick={() => void hardDelete()}>Hard delete</Button>}
    </div></PageHeaderPortal>
  </>

  if (selected) return (
    <section className="pay-runs pay-history-workspace pay-history-detail-page">
      {headerControls}
      <div className="pay-history-detail-head">
        <div><h3>{selected.clientName} · {selected.payPeriod}</h3><p>{selected.runName || selected.runType} · Run #{selected.id} · {selected.employeeCount.toLocaleString('en-IN')} employees</p></div>
        <span className={`pay-history-status ${selected.status.toLowerCase().replace(/\s+/g, '-')}`}>{selected.status}</span>
      </div>
      <section className="pay-history-metrics">
        <article><span>Payroll cost</span><b>{money(selected.payrollCost)}</b></article>
        <article><span>Net payable</span><b>{money(selected.netPay)}</b></article>
        <article><span>Unpaid employees</span><b>{unpaid.length.toLocaleString('en-IN')}</b></article>
        <article><span>Status</span><b className={`pay-history-status ${selected.status.toLowerCase().replace(/\s+/g, '-')}`}>{selected.status}</b></article>
      </section>
      {message && <p className="form-warning">{message}</p>}
      {canRecord ? <section className="payment-panel"><div><b>Record payment</b><span>All unpaid employees are selected by default. Deselect anyone whose payment will be made later.</span></div><label><span>Payment date</span><input type="date" value={paymentDate} onChange={event => setPaymentDate(event.target.value)} /></label><strong>{money(paymentTotal)}</strong><button type="button" disabled={busy || !selectedIds.length || paymentTotal <= 0} onClick={() => void record()}>{busy ? 'Recording...' : `Mark ${selectedIds.length} as paid`}</button>{paymentTotal <= 0 && <p className="payment-warning">No positive net payment is selected. Review the payroll calculation before recording payment.</p>}</section> : <p className="payment-warning">Payments can be recorded only after the run is approved.</p>}
      <section className="payment-workspace full-page">
        <header><div><span className="eyebrow purple">Employee payment status</span><h3>Run details</h3><p>{selected.employees.filter(employee => !employee.isSkipped).length.toLocaleString('en-IN')} employee records</p></div></header>
        <DataTable rows={selected.employees.filter(employee => !employee.isSkipped)} fillHeight getRowId={row => row.employeeId} exportFileName={`payment-status-${selected.payPeriod}`} columns={[
          { key: 'select', label: '', filterable: false, sortable: false, render: employee => canRecord && employee.paymentStatus !== 'Paid' ? <input type="checkbox" aria-label={`Select ${employee.employeeName} for payment`} checked={selectedIds.includes(employee.employeeId)} onChange={() => toggle(employee.employeeId)} /> : '' },
          { key: 'employee', label: 'Employee', value: employee => employee.employeeName, render: employee => <>{employee.employeeName}<small>{employee.employeeCode}</small></> },
          { key: 'department', label: 'Department' },
          { key: 'netPay', label: 'Net pay', value: employee => money(employee.netPay) },
          { key: 'paymentStatus', label: 'Payment status' },
          { key: 'paymentDateText', label: 'Payment date', value: employee => employee.paymentDate ? new Date(employee.paymentDate).toLocaleDateString('en-IN') : '-' }
        ]} />
      </section>
    </section>
  )

  return (
    <section className="pay-runs pay-history-workspace">
      {headerControls}
      {message && <p className="form-warning" role="status">{message}</p>}
      <section className="pay-history-table-wrap card">
        <DataTable
          rows={visibleRuns}
          fillHeight
          loading={loading}
          title="Pay run history"
          getRowId={run => run.id}
          emptyText="No payroll runs found."
          exportFileName="pay-run-history"
          hideInactiveClear
          actionsWidth={112}
          actions={run => <Button size="small" type="link" icon={<EyeOutlined />} loading={openingId === run.id} disabled={busy} onClick={() => void open(run)}>Open</Button>}
          columns={[
            { key: 'clientName', label: 'Client', width: 210, render: run => <>{run.clientName}<small>{run.runCode || `Run #${run.id}`}</small></> },
            { key: 'payPeriod', label: 'Pay period', width: 130 },
            { key: 'runName', label: 'Run', width: 220, value: run => run.runName || run.runType || 'Payroll run', render: run => <>{run.runName || run.runType || 'Payroll run'}<small>{run.reason || run.runType}</small></> },
            { key: 'status', label: 'Status', width: 145, render: run => <b className={`pay-history-status ${run.status.toLowerCase().replace(/\s+/g, '-')}`}>{run.status}</b> },
            { key: 'employeeCount', label: 'Employees', width: 120, render: run => run.employeeCount.toLocaleString('en-IN') },
            { key: 'payrollCost', label: 'Payroll cost', width: 160, value: run => Number(run.payrollCost || 0), render: run => money(run.payrollCost) },
            { key: 'netPay', label: 'Net pay', width: 160, value: run => Number(run.netPay || 0), render: run => <strong>{money(run.netPay)}</strong> },
          ]}
        />
      </section>
    </section>
  )
}
