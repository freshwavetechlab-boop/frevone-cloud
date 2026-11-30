import { Select } from 'antd'
import { clientSelectProps, type ClientChoice } from './ClientOption'
import './PayrollScopeSelect.css'

export type PayrollScopeOption = ClientChoice & { count: number }

type Props = {
  value: string | number
  options: PayrollScopeOption[]
  onChange: (value: string | number) => void
  disabled?: boolean
  ariaLabel: string
  placeholder?: string
  availabilityKind?: 'employees' | 'monthly-payroll'
  indicatorsPending?: boolean
}

/** Counts and module availability use the caller's already authorized scope. */
export default function PayrollScopeSelect({ value, options, onChange, disabled = false, ariaLabel, placeholder = 'Select', availabilityKind = 'employees', indicatorsPending = false }: Props) {
  const selected = options.find(option => option.value === value)
    ?? options.find(option => String(option.value) === String(value))
  return <Select<string | number>
    {...clientSelectProps(options, { availabilityKind, indicatorsPending })}
    className="app-search-select payroll-scope-select"
    aria-label={ariaLabel}
    disabled={disabled}
    value={selected?.value}
    title={selected?.label}
    placeholder={placeholder}
    popupMatchSelectWidth={360}
    virtual={false}
    onChange={next => onChange(next)}
  />
}
