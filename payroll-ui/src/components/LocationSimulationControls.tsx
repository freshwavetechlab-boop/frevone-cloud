import { useEffect, useState } from 'react'
import { Alert, Button, Input, Select, Spin } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import type { WorkLocation } from '../types/payroll'
import type { LocationSalaryBinding, LocationSalaryRulesDocument } from '../types/locationSalaryRules'
import type { SimulationResult } from '../services/payrollCalculationService'
import { getJsonResult } from '../services/apiClient'
import { getLocationSalaryRules } from '../services/locationSalaryRulesService'
import { locationSimulationRuleContext, prepareLocationSimulation, type LocationSimulationRow } from '../utils/locationSimulation'
import './LocationSimulationControls.css'

export function useLocationSimulationContext(clientId?: number, templateId?: string, draftBindings?: LocationSalaryBinding[], componentIds?: string[]) {
  const [state, setState] = useState<{ clientId?: number; document?: LocationSalaryRulesDocument; locations: WorkLocation[]; loading: boolean; error: string }>({ locations: [], loading: false, error: '' })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!clientId) { setState({ locations: [], loading: false, error: '' }); return }
    let cancelled = false
    setState({ clientId, locations: [], loading: true, error: '' })
    void Promise.all([getLocationSalaryRules(clientId), getJsonResult<WorkLocation[]>('/api/work-locations', [], { loader: false, toast: false })]).then(([rules, locations]) => {
      if (cancelled) return
      setState({ clientId, document: rules.ok ? rules.data : undefined, locations: locations.ok && Array.isArray(locations.data) ? locations.data.filter(location => location.clientId === clientId && location.isActive) : [], loading: false, error: !rules.ok ? rules.error : !locations.ok ? locations.error : '' })
    })
    const updated = (event: Event) => { if ((event as CustomEvent<{ clientId: number }>).detail?.clientId === clientId) setRetry(value => value + 1) }
    window.addEventListener('payroll:location-salary-rules-updated', updated)
    return () => { cancelled = true; window.removeEventListener('payroll:location-salary-rules-updated', updated) }
  }, [clientId, retry])
  const current = state.clientId === clientId
  const rules = locationSimulationRuleContext(current ? state.document : undefined, templateId, componentIds, draftBindings)
  return { locations: current ? state.locations : [], ...rules, revision: current ? state.document?.revision : undefined, loading: !!clientId && (!current || state.loading), error: current ? state.error : '', reload: () => setRetry(value => value + 1) }
}

export default function LocationSimulationControls({ locations, rows, onChange, payrollDays, loading, error, onRetry, employeeLabel, defaultPresentDays, defaultPayableDays }: {
  locations: WorkLocation[]; rows: LocationSimulationRow[]; onChange: (rows: LocationSimulationRow[]) => void; payrollDays: number | null;
  monthlyReferenceId?: number; onReferenceChange?: (id?: number) => void; loading?: boolean; error?: string; onRetry?: () => void; employeeLabel?: string;
  defaultPresentDays?: number | null; defaultPayableDays?: number | null;
}) {
  const shown = rows.length ? rows : [{ workLocationId: 0, presentDays: defaultPresentDays == null ? '' : String(defaultPresentDays), payableDays: defaultPayableDays == null ? '' : String(defaultPayableDays) }]
  const prepared = prepareLocationSimulation(shown, payrollDays)
  const change = (index: number, patch: Partial<LocationSimulationRow>) => onChange(shown.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row))
  const selected = new Set(shown.map(row => row.workLocationId))
  return <section className="location-simulation-controls" aria-label="Temporary simulation location attendance">
    <header><div><strong>Locations · {employeeLabel || 'Template scenario'}</strong><span>One Main template · monthly divisor {payrollDays ?? '—'} · one consolidated payslip</span></div><Button size="small" icon={<PlusOutlined />} disabled={loading || !!error || !locations.length || shown.length >= locations.length} onClick={() => onChange([...shown, { workLocationId: 0, presentDays: '', payableDays: '' }])}>Add location</Button></header>
    {loading && <Spin size="small" />}
    {error && <Alert type="warning" showIcon message={error} action={onRetry && <Button size="small" onClick={onRetry}>Retry locations</Button>} />}
    <div className="location-simulation-rows">{shown.map((row, index) => <div className="location-simulation-row" key={index}>
      <label>Work location<Select aria-label={`Simulation location ${index + 1}`} showSearch optionFilterProp="label" value={row.workLocationId || undefined} placeholder="Choose work location" disabled={loading || !!error} options={locations.map(location => ({ value: location.id, label: `${location.name}${location.city ? ` · ${location.city}` : ''}`, disabled: selected.has(location.id) && location.id !== row.workLocationId }))} onChange={workLocationId => change(index, { workLocationId })} /></label>
      <label>Present days<Input aria-label={`Simulation location ${index + 1} present days`} inputMode="decimal" value={row.presentDays} placeholder="Enter days" disabled={loading || !!error} onChange={event => change(index, { presentDays: event.target.value })} /></label>
      <label>Payable days<Input aria-label={`Simulation location ${index + 1} payable days`} inputMode="decimal" value={row.payableDays} placeholder="Enter days" disabled={loading || !!error} onChange={event => change(index, { payableDays: event.target.value })} /></label>
      {shown.length > 1 && <Button size="small" danger type="text" icon={<DeleteOutlined />} aria-label={`Remove simulation location ${index + 1}`} disabled={loading} onClick={() => onChange(shown.filter((_, rowIndex) => rowIndex !== index))} />}
    </div>)}</div>
    <div className="location-simulation-summary" aria-live="polite">{prepared.valid ? <span>Present {prepared.presentDays} · Payable {prepared.payableDays} / {payrollDays} · {rows.length || 1} locations</span> : <span>{prepared.error}</span>}<span>Blank days = pending · configured location formulas apply automatically; other amounts use the Main template / employee input.</span></div>
  </section>
}

export function LocationSimulationBreakdown({ result, locations }: { result?: SimulationResult | null; locations: WorkLocation[] }) {
  const lines = result?.lines.filter(line => line.locationParts?.length) ?? []
  if (!lines.length) return null
  const locationName = (id: number) => locations.find(location => location.id === id)?.name || result?.locations?.find(location => location.workLocationId === id)?.workLocationName || `Location #${id}`
  const money = (amount?: number) => amount == null ? 'Pending' : amount.toLocaleString('en-IN', { maximumFractionDigits: 4 })
  return <details className="location-simulation-breakdown"><summary>Location calculation breakdown</summary><div className="location-simulation-breakdown-scroll"><table><thead><tr><th>Component</th><th>Work location</th><th>Present / Payable</th><th>Formula used</th><th>Payable amount</th></tr></thead><tbody>{lines.flatMap(line => line.locationParts!.some(part => part.scope === 'Monthly') ? [<tr key={`${line.code}:monthly`}><th scope="row">{line.name}</th><td>Employee monthly total</td><td>Combined attendance</td><td><code>{line.formula}</code></td><td>{money(line.earned)}</td></tr>] : line.locationParts!.map((part, index) => <tr key={`${line.code}:${part.partKey || index}`}><th scope="row">{line.name}</th><td>{locationName(part.workLocationId)}</td><td>{part.presentDays ?? '—'} / {part.payableDays ?? '—'}</td><td><code>{part.formula || line.formula}</code></td><td>{money(part.earned)}</td></tr>))}</tbody></table></div></details>
}
