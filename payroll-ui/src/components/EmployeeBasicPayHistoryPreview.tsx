import { useEffect, useRef } from 'react'
import { Alert, Button } from 'antd'
import { safeJsonObject } from '../shared/json'
import type { Component, EmployeeInfotypeRecord, Structure } from '../types/payroll'
import { scopeSalaryTemplates } from '../utils/salaryTemplateContext'

type Props = {
  record: EmployeeInfotypeRecord
  templates: Structure[]
  components: Component[]
  onBack: () => void
}

const dateLabel = (value?: string | null) => value?.slice(0, 10) || ''
const savedMoney = (amount: unknown) => {
  if (typeof amount === 'number' && Number.isFinite(amount)) return `Rs ${amount.toLocaleString('en-IN', { maximumFractionDigits: 20 })}`
  if (typeof amount === 'string' && /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount.trim())) return `Rs ${amount.trim()}`
  return undefined
}

export default function EmployeeBasicPayHistoryPreview({ record, templates, components, onBack }: Props) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'start', inline: 'nearest' })
    panel.current?.focus({ preventScroll: true })
  }, [record.id])

  const data = safeJsonObject<Record<string, unknown>>(record.dataJson, {})
  const templateRef = data.SalaryStructureId ?? data.salaryStructureId
  const templateId = (typeof templateRef === 'string' || typeof templateRef === 'number') ? String(templateRef).split(':')[0].trim() : ''
  const savedTemplateName = data.SalaryTemplateName ?? data.salaryTemplateName
  const templateName = (typeof savedTemplateName === 'string' && savedTemplateName.trim())
    || scopeSalaryTemplates(templates, record.clientId).find(template => String(template.id) === templateId)?.name
    || (templateId && templateId !== '0' ? `Template #${templateId}` : 'No template assigned')
  const annualCtc = savedMoney(data.AnnualCtc ?? data.annualCtc)
  const savedComponents = data.SalaryComponents ?? data.salaryComponents
  const amounts = typeof savedComponents === 'string' ? safeJsonObject<Record<string, unknown>>(savedComponents, {})
    : savedComponents && typeof savedComponents === 'object' && !Array.isArray(savedComponents) ? savedComponents : {}
  const componentsById = new Map(components.map(component => [String(component.id), component]))
  const componentsByCode = new Map(components.map(component => [component.code.toUpperCase(), component]))
  const rows = Object.entries(amounts).flatMap(([key, value]) => {
    const amount = savedMoney(value)
    if (!amount) return []
    const component = componentsById.get(key) ?? componentsByCode.get(key.toUpperCase())
    return [{ key, code: component?.code || key, name: component?.name || 'Saved component', amount }]
  })
  const from = dateLabel(record.effectiveFrom), to = dateLabel(record.effectiveTo)
  const period = to ? `${from} to ${to}` : `From ${from}`

  return <section className="employee-salary-panel" tabIndex={-1} ref={panel} aria-label="Historical Basic Pay preview">
    <Alert type="info" showIcon message={`Viewing Basic Pay · ${period}`} description="Read-only preview of saved amounts."
      action={<Button size="small" onClick={onBack}>Back to current Basic Pay</Button>} />
    <div className="employee-salary-summary employee-salary-history-summary">
      <article><span>Salary template</span><b>{templateName}</b></article>
      <article><span>Saved Annual CTC</span><b>{annualCtc ?? '—'}</b></article>
    </div>
    <div className="employee-salary-table">
      <div className="employee-salary-row employee-salary-head employee-salary-history-row">
        <span>Code</span><span>Component</span><span>Saved amount / rate</span>
      </div>
      {rows.length ? rows.map(({ key, code, name, amount }) => <div className="employee-salary-row employee-salary-history-row" key={key}>
        <strong title={code}>{code}</strong><strong title={name}>{name}</strong><output title={amount}>{amount}</output>
      </div>) : <p className="employee-salary-empty">No component amounts were saved for this entry.</p>}
    </div>
  </section>
}
