import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Radio, Select } from 'antd'
import { CheckCircleOutlined } from '@ant-design/icons'
import type { Employee } from '../types/payroll'
import './RegularPayrollEmployeePicker.css'

export type RegularPayrollPickerEmployee = Pick<Employee, 'id' | 'clientId' | 'employeeCode' | 'firstName' | 'lastName' | 'isActive'>

type Props = {
  clientId: number
  employees: RegularPayrollPickerEmployee[]
  includedIds: number[]
  onChange: (ids: number[]) => void
  disabled?: boolean
  loading?: boolean
  savedRunId?: number | null
  payrollReadyCount?: number
  onSelectPayrollReady?: () => void
  selectingPayrollReady?: boolean
}
type SelectionMode = 'one' | 'multiple'
type EmployeeOption = { value: number; label: string; searchText: string }

/** Uses the eligible policy/location roster supplied by the payroll workspace. */
export default function RegularPayrollEmployeePicker({ clientId, employees, includedIds, onChange, disabled = false, loading = false, savedRunId, payrollReadyCount, onSelectPayrollReady, selectingPayrollReady = false }: Props) {
  const [mode, setMode] = useState<SelectionMode>(includedIds.length > 1 ? 'multiple' : 'one')
  const eligible = useMemo(() => {
    const seen = new Set<number>()
    return employees.filter(employee => {
      if (employee.clientId !== clientId || !employee.isActive || !Number.isSafeInteger(employee.id) || employee.id <= 0 || seen.has(employee.id)) return false
      seen.add(employee.id)
      return true
    })
  }, [clientId, employees])
  const eligibleIds = eligible.map(employee => employee.id)
  const selectedIds = [...new Set(includedIds)].filter(id => eligibleIds.includes(id))
  const invalidSelection = includedIds.some(id => !eligibleIds.includes(id)) || new Set(includedIds).size !== includedIds.length
  const blocked = disabled || loading
  const selectionScope = JSON.stringify([clientId, [...eligibleIds].sort((a, b) => a - b), mode])
  const current = useRef({ scope: selectionScope, blocked })
  current.current = { scope: selectionScope, blocked }

  // External roster/code selection may contain multiple people. A deliberate
  // multiple mode remains available when the selection becomes one or empty.
  useEffect(() => { if (includedIds.length > 1) setMode('multiple') }, [includedIds.length])

  const emit = (ids: number[]) => {
    if (current.current.blocked || current.current.scope !== selectionScope
      || ids.length !== new Set(ids).size || ids.some(id => !Number.isSafeInteger(id) || !eligibleIds.includes(id))) return
    onChange([...ids])
  }
  const chooseMode = (next: unknown) => {
    if (current.current.blocked || current.current.scope !== selectionScope || next !== 'one' && next !== 'multiple' || next === mode) return
    setMode(next)
    // Selecting one person must be explicit; never take the first of a bulk roster.
    if (next === 'one' && includedIds.length > 1) emit([])
  }
  const options: EmployeeOption[] = eligible.map(employee => {
    const name = `${employee.firstName || ''} ${employee.lastName || ''}`.replace(/\s+/g, ' ').trim()
    const label = [employee.employeeCode?.trim(), name].filter(Boolean).join(' · ') || `Employee ${employee.id}`
    return { value: employee.id, label, searchText: label.toLocaleLowerCase() }
  })
  const filterOption = (input: string, option?: EmployeeOption) => (option?.searchText || '').includes(input.trim().toLocaleLowerCase())
  const commonSelectProps = {
    className: 'app-search-select regular-employee-picker-select', options, disabled: blocked, loading,
    allowClear: true, showSearch: true, optionFilterProp: 'searchText', filterOption,
    notFoundContent: loading ? 'Loading employees…' : 'No employees in this policy and location.',
  }

  return <section className="regular-employee-picker" aria-label="Payroll employee selection">
    <div className="regular-employee-picker-heading">
      <strong>{savedRunId ? 'Employees for next payroll' : 'Employees to run'}</strong>
      <Radio.Group className="regular-employee-picker-mode" aria-label="Payroll employee selection mode" size="small" optionType="button" buttonStyle="solid"
        options={[{ label: 'One employee', value: 'one' }, { label: 'Multiple employees', value: 'multiple' }]} value={mode} disabled={blocked}
        onChange={event => chooseMode(event.target.value)} />
    </div>
    <div className="regular-employee-picker-controls">
      {mode === 'one'
        ? <Select<number, EmployeeOption> {...commonSelectProps} aria-label="Employee for payroll" data-testid="regular-payroll-single-employee"
          placeholder="Search employee name or code" value={selectedIds.length === 1 ? selectedIds[0] : undefined}
          onChange={value => emit(value == null ? [] : [value])} />
        : <Select<number[], EmployeeOption> {...commonSelectProps} aria-label="Employees for payroll" data-testid="regular-payroll-multiple-employees"
          mode="multiple" maxTagCount="responsive" placeholder="Select one or more employees by name or code" value={selectedIds}
          onChange={values => { if (Array.isArray(values)) emit(values) }} />}
      <div className="regular-employee-picker-actions">
        {onSelectPayrollReady && <Button size="small" type="primary" icon={<CheckCircleOutlined />} data-testid="regular-select-payroll-ready"
          loading={selectingPayrollReady} disabled={blocked || !eligibleIds.length} onClick={() => { if (!current.current.blocked && current.current.scope === selectionScope) onSelectPayrollReady() }}>
          Select payroll-ready employees{payrollReadyCount != null ? ` (${payrollReadyCount})` : ''}
        </Button>}
        {mode === 'multiple' && <Button size="small" disabled={blocked || !eligibleIds.length} onClick={() => { if (eligibleIds.length) emit(eligibleIds) }}>Select all ({eligibleIds.length})</Button>}
        <Button size="small" disabled={blocked || !includedIds.length} onClick={() => emit([])}>Clear selection</Button>
      </div>
    </div>
    <div className="regular-employee-picker-status"><span role="status">{selectedIds.length} selected · {eligible.length} available in this policy and location</span>
      {invalidSelection && <span className="regular-employee-picker-warning" role="alert">Review the employee selection for this scope.</span>}
    </div>
    {savedRunId != null && savedRunId > 0 && <p className="regular-employee-picker-saved-note">Choosing employees prepares a new payroll. Saved run #{savedRunId} remains in Run history.</p>}
  </section>
}
