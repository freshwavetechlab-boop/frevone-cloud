import './ClientOption.css'
import { enrichClientChoice, useClientMetadata } from '../hooks/useClientMetadata'

export type ClientChoice<Value extends string | number = string | number> = {
  value: Value; label: string; code?: string; disabled?: boolean; kind?: 'client'; clientId?: number; logoDataUrl?: string
  count?: number; available?: boolean; hasData?: boolean; hasPayroll?: boolean; hasTemplate?: boolean; hint?: string
}
type ClientSource<Value extends string | number> = {
  id: Value; name: string; code?: string | null; logoDataUrl?: string | null; activeEmployeeCount?: number
  employeeCount?: number; count?: number; available?: boolean; hasData?: boolean; hasPayroll?: boolean; hasTemplate?: boolean; hasSavedBatch?: boolean
}
type ClientDisplay = { indicatorsPending?: boolean; availabilityKind?: 'employees' | 'monthly-payroll' }

export const clientEmployeeCount = (value?: number) => Number.isFinite(value) ? Math.max(0, Math.trunc(value!)) : undefined

export const clientChoice = <Value extends string | number>(client: ClientSource<Value>): ClientChoice<Value> => ({
  value: client.id, label: client.name, code: client.code ?? '', kind: 'client',
  ...(Number.isSafeInteger(Number(client.id)) && Number(client.id) > 0 ? { clientId: Number(client.id) } : {}),
  ...(client.logoDataUrl ? { logoDataUrl: client.logoDataUrl } : {}),
  ...(clientEmployeeCount(client.activeEmployeeCount ?? client.employeeCount ?? client.count) == null ? {} : { count: clientEmployeeCount(client.activeEmployeeCount ?? client.employeeCount ?? client.count) }),
  ...(client.available == null && client.hasSavedBatch == null ? {} : { available: client.available ?? client.hasSavedBatch }),
  ...(client.hasData == null ? {} : { hasData: client.hasData }),
  ...(client.hasPayroll == null ? {} : { hasPayroll: client.hasPayroll }),
  ...(client.hasTemplate == null ? {} : { hasTemplate: client.hasTemplate }),
})

export const clientSearchText = (name: string, code?: string | null) => [name, code?.trim()].filter(Boolean).join(' ')

export function ClientOptionName({ name, code }: { name: string; code?: string | null }) {
  return <span className="client-choice-copy"><span>{name}</span>{code?.trim() && <small>{code}</small>}</span>
}

type ClientOptionLabelProps = { choice: ClientChoice; selected?: boolean } & ClientDisplay
export function ClientOptionLabel(props: ClientOptionLabelProps) {
  const directory = useClientMetadata()
  return <ClientOptionContent {...props} choice={enrichClientChoice(props.choice, directory)} />
}
export function ClientOptionContent({ choice, selected = false, indicatorsPending = false, availabilityKind = 'employees' }: ClientOptionLabelProps) {
  const count = clientEmployeeCount(choice.count)
  const available = choice.available ?? choice.hasData ?? (count == null ? undefined : count > 0)
  const presenceLabel = choice.hasTemplate ? 'Salary template configured' : 'Payroll exists · any month or location'
  const availabilityLabel = available == null ? 'Data status unavailable' : availabilityKind === 'monthly-payroll' ? available ? 'Payroll exists for selected month' : 'No saved payroll for selected month' : available ? 'Employees or configured data available' : 'No employees or configured data'
  return <span className={`client-choice-label${selected ? ' is-selected-label' : ' is-option-label'}${indicatorsPending ? ' is-pending' : available ? ' has-data' : ' is-empty'}`}>
    <span className="client-choice-markers">
      <span className={`client-choice-dot${!indicatorsPending && available ? ' has-data' : ''}`} role="img" aria-label={indicatorsPending ? 'Checking availability' : availabilityLabel} title={indicatorsPending ? 'Checking availability' : availabilityLabel}>{indicatorsPending ? '…' : ''}</span>
      {!indicatorsPending && (choice.hasPayroll || choice.hasTemplate) && <span className="client-choice-dot is-configured" role="img" aria-label={presenceLabel} title={presenceLabel} />}
    </span>
    {choice.logoDataUrl && <img className="client-choice-logo" src={choice.logoDataUrl} alt={`${choice.label} logo`} loading="lazy" decoding="async" onError={event => { event.currentTarget.hidden = true }} onLoad={event => { event.currentTarget.hidden = false }} />}
    <span className="client-choice-main"><ClientOptionName name={choice.label} code={selected ? undefined : choice.code} />{!selected && choice.hint && <small className="client-choice-hint">{choice.hint}</small>}</span>
    {!indicatorsPending && count != null && <span className={`client-choice-count${available ? ' has-data' : ''}`} aria-label={`${count.toLocaleString('en-IN')} employees`} title={`${count.toLocaleString('en-IN')} employees`}>{count.toLocaleString('en-IN')}</span>}
  </span>
}

/** One client presentation; scope, values and disabled decisions stay with the caller. */
export function clientSelectProps<Value extends string | number>(choices: (Omit<ClientChoice<Value>, 'code'> & { code?: string | null })[], display: ClientDisplay = {}) {
  return {
    showSearch: true,
    optionFilterProp: 'searchText',
    optionLabelProp: 'selectedLabel',
    popupClassName: 'app-search-select-dropdown client-choice-popup',
    filterOption: (search: string, option?: { label?: unknown; searchText?: string }) => (option?.searchText ?? '').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    options: choices.map(choice => {
      const normalized: ClientChoice<Value> = { ...choice, code: choice.code ?? '' }
      return { ...normalized, title: normalized.label, selectedLabel: <ClientOptionLabel choice={normalized} selected {...display} />, searchText: clientSearchText(normalized.label, normalized.code), label: <ClientOptionLabel choice={normalized} {...display} /> }
    }),
  }
}
