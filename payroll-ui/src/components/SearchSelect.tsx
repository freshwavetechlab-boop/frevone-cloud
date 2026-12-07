import { PlusOutlined } from '@ant-design/icons'
import { Button, Divider, Select } from 'antd'
import { clientSelectProps, type ClientChoice } from './ClientOption'

export type SearchOption = ClientChoice
export type SearchSelectAddAction = { label: string; onClick: () => void; disabled?: boolean; disabledReason?: string; testId?: string }

export default function SearchSelect({ id, value, options, onChange, placeholder = 'Select', disabled = false, allowClear = false, addAction, testId }: { id?: string; value?: string | number; options: SearchOption[]; onChange?: (value: string) => void; placeholder?: string; disabled?: boolean; allowClear?: boolean; addAction?: SearchSelectAddAction; testId?: string }) {
  const normalizedOptions = options.map(item => ({ ...item, value: String(item.value) }))
  const selectedValue = resolveSelectedValue(value, normalizedOptions)
  const clientOptions = normalizedOptions.some(item => item.kind === 'client' || item.code || item.logoDataUrl)
  return <Select<string>
    id={id}
    className="app-search-select"
    popupClassName="app-search-select-dropdown"
    allowClear={allowClear}
    disabled={disabled}
    data-testid={testId}
    value={selectedValue}
    placeholder={placeholder}
    {...(clientOptions ? clientSelectProps(normalizedOptions) : {
      showSearch: true, options: normalizedOptions, optionFilterProp: 'label',
    })}
    onChange={next => onChange?.(next == null ? '' : String(next))}
    dropdownRender={menu => addAction ? <>
      <Button
        block
        type="text"
        icon={<PlusOutlined />}
        disabled={addAction.disabled}
        title={addAction.disabled ? addAction.disabledReason : undefined}
        data-testid={addAction.testId}
        style={{ justifyContent: 'flex-start' }}
        onMouseDown={event => event.preventDefault()}
        onClick={addAction.onClick}
      >{addAction.label}</Button>
      <Divider style={{ margin: '4px 0' }} />
      {menu}
    </> : menu}
  />
}

export const selectOptions = (items: Array<string | number | SearchOption>, emptyLabel?: string, emptyValue: string | number = '') => [
  ...(emptyLabel ? [{ value: emptyValue, label: emptyLabel }] : []),
  ...items.map(item => typeof item === 'object' ? item : { value: item, label: String(item) })
]

function resolveSelectedValue(value: string | number | undefined, options: SearchOption[]) {
  const raw = String(value ?? '')
  if (options.some(option => option.value === raw)) return raw
  if (!raw || raw === '0') return undefined
  const token = raw.match(/^([^:]+):(.+)$/)?.[1] || raw.match(/^(\d+)[.\-]\s*(.+)$/)?.[1]
  return token && options.some(option => option.value === token) ? token : raw
}
