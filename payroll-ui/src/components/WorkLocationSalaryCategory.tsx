import { Form, Select } from 'antd'

const categories = [{ value: '', label: 'Not set' }, { value: 'Metro', label: 'Metro' }, { value: 'NonMetro', label: 'Non-Metro' }]
export const salaryCityCategoryLabel = (value?: string | null) => value === 'NonMetro' ? 'Non-Metro' : value || 'Not set'

export default function WorkLocationSalaryCategory({ value, error, onChange }: { value?: string | null; error?: string | null; onChange: (value: string) => void }) {
  const options = value && !categories.some(option => option.value === value) ? [...categories, { value, label: `${value} (saved)` }] : categories
  return <Form.Item label="Salary city category" validateStatus={error ? 'warning' : undefined} help={error || undefined}><Select aria-label="Work location salary city category" disabled={!!error} placeholder={error ? 'Category unavailable' : undefined} value={error ? undefined : value || ''} options={options} onChange={next => { if (!error && options.some(option => option.value === next)) onChange(next) }} /></Form.Item>
}
