import { useEffect, useState } from 'react'
import { Alert, Button, Select, Space } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { loadEmployeeSalaryInputsSetup } from '../services/employeeSalaryInputsService'
import { employeePayrollDataColumns } from '../utils/employeePayrollDataWorkbook'
import type { EmployeeSalaryInputColumn } from '../utils/employeeSalaryComponentsWorkbook'
import { useAuthSession } from './AuthGate'
import './EmployeeSalaryColumnPicker.css'

type ColumnPickerProps = {
  scope: string
  columns: readonly EmployeeSalaryInputColumn[]
  busy: boolean
  downloadLabel: string
  onDownload: (columnIds: string[]) => void
  allowNoSelection?: boolean
  disabled?: boolean
  testId?: string
}

export default function EmployeeSalaryColumnPicker({ scope, columns, busy, downloadLabel, onDownload, allowNoSelection, disabled, testId }: ColumnPickerProps) {
  const session = useAuthSession()
  const [preference, setPreference] = useSessionPreference<{ ids?: string[] }>(`employee-salary-columns:${session?.user.id}:${scope}`, {})
  const saved = Array.isArray(preference.ids) ? preference.ids : undefined
  const selected = columns.filter(column => !saved || saved.includes(column.id)).map(column => column.id)
  const allSelected = selected.length === columns.length
  useEffect(() => {
    if (saved && saved.length !== selected.length) setPreference({ ids: selected })
  }, [saved, selected, setPreference])

  return <div className="employee-salary-column-picker">
    {!!columns.length && <>
      <div className="employee-salary-column-picker-heading">
        <strong>Salary columns in Excel</strong>
        <span>{selected.length} of {columns.length} selected</span>
      </div>
      <Select<string[]> aria-label="Salary columns in Excel" mode="multiple" showSearch optionFilterProp="label"
        placeholder="Choose salary columns" value={selected} maxTagCount="responsive" disabled={busy}
        onChange={ids => setPreference({ ids })}
        options={columns.map(column => ({ value: column.id, label: column.name }))} />
      <Space wrap>
        <Button size="small" disabled={busy || allSelected} onClick={() => setPreference({})}>Select all</Button>
        <Button size="small" disabled={busy || !selected.length} onClick={() => setPreference({ ids: [] })}>Clear selection</Button>
      </Space>
    </>}
    {!selected.length && allowNoSelection && <small>The download will include employee fields and Monthly CTC.</small>}
    <Button data-testid={testId} aria-label={downloadLabel} icon={<DownloadOutlined aria-hidden />} loading={busy}
      disabled={disabled || (!allowNoSelection && !selected.length)} onClick={() => onDownload(selected)}>{downloadLabel}</Button>
  </div>
}

export function PayrollSalaryColumnPicker({ clientId, templateId, operation, ...picker }: Omit<ColumnPickerProps, 'scope' | 'columns' | 'allowNoSelection'> & {
  clientId: number
  templateId: string
  operation: string
}) {
  const [columns, setColumns] = useState<EmployeeSalaryInputColumn[]>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void loadEmployeeSalaryInputsSetup(clientId, controller.signal)
      .then(context => employeePayrollDataColumns(context, templateId))
      .then(available => { if (!controller.signal.aborted) setColumns(available) })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Salary columns could not be loaded.')
      })
    return () => controller.abort()
  }, [clientId, templateId, revision])

  if (error) return <Alert showIcon type="error" message={error}
    action={<Button size="small" disabled={picker.busy} onClick={() => { setError(''); setRevision(value => value + 1) }}>Retry</Button>} />
  if (!columns) return <Button disabled loading icon={<DownloadOutlined />}>Loading salary columns</Button>
  return <EmployeeSalaryColumnPicker {...picker} scope={`${clientId}:payroll:${operation}:${templateId}`} columns={columns} allowNoSelection />
}
