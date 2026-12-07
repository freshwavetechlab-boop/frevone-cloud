import type { CSSProperties, ReactNode } from 'react'
import './ViewMenu.css'

type ViewValue = string | number
type ViewOption<T extends ViewValue> = T | { value: T; label?: ReactNode; disabled?: boolean }
export default function ViewMenu<T extends ViewValue>({ options, value, onChange, className = '', disabled = false, style, 'aria-label': ariaLabel = 'Change view' }: {
  options: readonly ViewOption<T>[]; value?: T; onChange?: (value: T) => void
  className?: string; disabled?: boolean; style?: CSSProperties; 'aria-label'?: string
}) {
  const items = options.map(option => typeof option === 'object' ? option : { value: option, label: option })
  const selected = items.find(option => option.value === value)
  if (items.length < 2) return null
  const title = `View: ${typeof selected?.label === 'string' ? selected.label : value ?? 'Choose layout'}`
  return <label className={`app-view-menu ${className}`} style={style} title={title}>
    <span>View</span>
    <select aria-label={ariaLabel} value={String(value ?? '')} disabled={disabled} onChange={event => {
      if (disabled) return
      const option = items.find(item => String(item.value) === event.target.value)
      if (option && !option.disabled && option.value !== value) onChange?.(option.value)
    }}>
      {items.map(option => <option key={String(option.value)} value={String(option.value)} disabled={option.disabled}>{option.label ?? String(option.value)}</option>)}
    </select>
  </label>
}
