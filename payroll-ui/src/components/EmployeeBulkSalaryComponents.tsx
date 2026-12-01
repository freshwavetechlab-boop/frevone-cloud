import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Space, Tag } from 'antd'
import { DownloadOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons'
import type { Employee, Setup } from '../types/payroll'
import { getJsonResult } from '../services/apiClient'
import { getLocationSalaryRules } from '../services/locationSalaryRulesService'
import { buildEmployeeSalaryComponentsWorkbook, employeeSalaryComponentsModel, prepareEmployeeSalaryComponentsUpload, type EmployeeSalaryComponentsContext } from '../utils/employeeSalaryComponentsWorkbook'
import { downloadXlsx } from '../utils/xlsx'
import FileDropZone from './FileDropZone'

const today = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

async function loadSalaryContext(clientId: number): Promise<EmployeeSalaryComponentsContext> {
  const options = { loader: false, toast: false, timeoutMs: 30000 }
  const [setup, employees, locationRules] = await Promise.all([
    getJsonResult<Setup | null>(`/api/setup?clientId=${clientId}&employeeSalaryInputs=true`, null, options),
    getJsonResult<Employee[]>('/api/employees', [], options),
    getLocationSalaryRules(clientId, options),
  ])
  if (!setup.ok || !setup.data || !Array.isArray(setup.data.salaryStructures) || !Array.isArray(setup.data.salaryComponents))
    throw Error(setup.error || 'Salary templates could not be loaded. Retry before downloading.')
  if (!employees.ok || !Array.isArray(employees.data)) throw Error(employees.error || 'Employees could not be loaded.')
  if (!locationRules.ok) throw Error(locationRules.error || 'Location formulas could not be checked. Retry before downloading.')
  return { clientId, setup: setup.data, employees: employees.data.filter(employee => employee.clientId === clientId), locationRules: locationRules.data }
}

export default function EmployeeBulkSalaryComponents({ clientId, clientName, onClose, onPrepared }: {
  clientId: number; clientName: string; onClose: () => void; onPrepared: (file: File) => Promise<void>
}) {
  const [context, setContext] = useState<EmployeeSalaryComponentsContext>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [file, setFile] = useState<File>(), [effectiveFrom, setEffectiveFrom] = useState(today)
  const pending = useRef(false), generation = useRef(0)
  const run = async (action?: (current: EmployeeSalaryComponentsContext) => void | Promise<void>) => {
    if (pending.current) return
    pending.current = true
    const token = generation.current
    setBusy(true); setError('')
    try {
      const current = await loadSalaryContext(clientId)
      if (token !== generation.current) return
      employeeSalaryComponentsModel(current)
      setContext(current)
      await action?.(current)
    } catch (failure) {
      if (token === generation.current) setError(failure instanceof Error ? failure.message : 'Salary inputs could not be loaded.')
    } finally {
      if (token === generation.current) { pending.current = false; setBusy(false) }
    }
  }
  useEffect(() => {
    generation.current++; pending.current = false
    void run()
    return () => { generation.current++; pending.current = false }
  }, [clientId]) // eslint-disable-line react-hooks/exhaustive-deps
  const model = context ? employeeSalaryComponentsModel(context) : undefined
  const missing = model ? model.employees.length - model.assignments.size : 0
  const review = () => {
    if (!file) return
    const token = generation.current
    void run(async current => {
      const prepared = await prepareEmployeeSalaryComponentsUpload(file, effectiveFrom, current)
      if (token === generation.current && current.clientId === clientId) await onPrepared(prepared)
    })
  }
  return <Modal open title={`Bulk salary components · ${clientName}`} width={700} onCancel={onClose}
    closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<Space wrap>
      <Button onClick={onClose} disabled={busy}>Close</Button>
      <Button type="primary" icon={<UploadOutlined />} loading={busy} disabled={!file?.name.toLowerCase().endsWith('.xlsx') || !effectiveFrom || !model?.columns.length} onClick={review}>Review salary updates</Button>
    </Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <p>Download existing employees, fill their salary amounts and upload the same Excel. Only zero-default inputs are included; template and location formulas calculate automatically.</p>
      {model && <Space wrap><Tag>{model.employees.length} employees</Tag><Tag color="purple">{model.columns.length} salary input columns</Tag></Space>}
      <Button icon={<DownloadOutlined />} loading={busy} disabled={!model?.columns.length || !model.employees.length}
        onClick={() => void run(current => downloadXlsx('employee-salary-components.xlsx', buildEmployeeSalaryComponentsWorkbook(current)))}>Download salary components</Button>
      {!!missing && <Alert type="warning" showIcon message={`${missing} employees do not have an active salary template. Their salary cells stay blank; assign a template before filling their amounts.`} />}
      {model && !model.columns.length && <Alert type="info" showIcon message="No zero-default salary inputs found in assigned templates. Formula components do not need employee amounts." />}
      <label style={{ display: 'grid', gap: 6 }}>Salary effective from
        <input type="date" aria-label="Salary components effective from" value={effectiveFrom} disabled={busy} onChange={event => setEffectiveFrom(event.target.value)} />
      </label>
      <div inert={busy}><FileDropZone accept=".xlsx" title="Upload completed salary components" hint="Use the downloaded Excel. Blank keeps current amount; 0 sets it to zero." fileName={file?.name}
        onFile={selected => { setFile(selected); setError(selected.name.toLowerCase().endsWith('.xlsx') ? '' : 'Upload the downloaded .xlsx workbook.') }} /></div>
      <small>Employee ID, code and name identify existing employees. Salary templates and other employee details stay as saved. Review the effective date for earlier payroll months.</small>
      {error && <Alert type="error" showIcon message={error} action={<Button size="small" icon={<ReloadOutlined />} disabled={busy} onClick={() => void run()}>Retry</Button>} />}
    </Space>
  </Modal>
}
