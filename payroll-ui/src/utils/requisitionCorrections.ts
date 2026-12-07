import type { SaveRecruitmentRequisition } from '../types/payroll'
import { requisitionTextErrors, type RequisitionTextLimit } from '../services/requisitionTextLimits'

export type RequisitionCorrection = { name: (string | number)[]; label: string; errors: string[]; section: 'essentials' | 'advanced' | 'popup' }
const essentials = new Set(['clientId', 'requesterUserId', 'requestDate', 'positionTitle', 'department', 'numberOfOpenings', 'hiringType', 'employmentType', 'positionCategory', 'hiringPriority', 'jobLocation', 'targetJoiningDate', 'isReplacement', 'budgetAvailable', 'replacementEmployeeId', 'budgetAmount', 'budgetApproverUserId'])
const advanced = new Set(['businessUnit', 'costCenter', 'workMode', 'project', 'experienceRange', 'salaryMin', 'salaryMax', 'currency', 'reasonForHiring', 'externalPositionCode', 'sourceType', 'sourceReference', 'sourceDocumentDate', 'sourceDocumentName', 'sourceAuthority', 'externalApprovalStatus', 'ctcFlexibilityPercent', 'negotiationSlaExtensionMinutes', 'sourceNotes'])
export const correctionSection = (field: string): RequisitionCorrection['section'] => essentials.has(field) ? 'essentials' : advanced.has(field) ? 'advanced' : 'popup'
type FieldError = { name: string | (string | number)[]; errors: string[] }
const fieldLabels: Record<string, string> = { clientId: 'Client', requesterUserId: 'Requested by', requestDate: 'Request date', positionTitle: 'Role / position', numberOfOpenings: 'Openings', targetJoiningDate: 'Target joining', replacementEmployeeId: 'Employee being replaced', budgetAmount: 'Annual hiring budget', budgetApproverUserId: 'Budget approver' }

export function requisitionCorrections(values: Partial<SaveRecruitmentRequisition>, limits: RequisitionTextLimit[], validation: FieldError[] = []): RequisitionCorrection[] {
  const rows = new Map<string, RequisitionCorrection>()
  for (const issue of [...requisitionTextErrors(values, limits), ...validation]) {
    if (!issue.errors.length) continue
    const name = Array.isArray(issue.name) ? issue.name : [issue.name]
    const field = String(name[0]), key = JSON.stringify(name)
    const current = rows.get(key)
    rows.set(key, { name, section: correctionSection(field),
      label: fieldLabels[field] || limits.find(rule => rule.field === field)?.label || field.replace(/([A-Z])/g, ' $1').replace(/^./, value => value.toUpperCase()),
      errors: [...new Set([...(current?.errors || []), ...issue.errors])] })
  }
  return [...rows.values()]
}

export function focusRequisitionCorrection(form: { scrollToField: (name: (string | number)[], options: { block: 'center'; behavior: 'smooth' }) => void; getFieldInstance: (name: (string | number)[]) => { focus?: (options?: FocusOptions) => void } | undefined }, name: (string | number)[]) {
  form.scrollToField(name, { block: 'center', behavior: 'smooth' })
  form.getFieldInstance(name)?.focus?.({ preventScroll: true })
}
