import type { Client, RecruitmentRequisition, SaveRecruitmentRequisition } from '../types/payroll'

export type RecruitmentRequestDefaults = Pick<SaveRecruitmentRequisition, 'businessUnit' | 'costCenter' | 'project' | 'businessJustification' | 'reasonForHiring' | 'externalPositionCode'>

export function recruitmentRequestDefaults(client: Pick<Client, 'id' | 'name'>): RecruitmentRequestDefaults {
  const name = client.name.trim()
  const label = (suffix: string, maximum: number) => `${name.slice(0, maximum - suffix.length - 1).trimEnd()} ${suffix}`
  const code = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 38) || 'CLIENT'
  return {
    businessUnit: label('Business Unit', 120), costCenter: label('Cost Center', 120), project: label('Project', 160),
    businessJustification: `Recruit for the assigned role to support ${name.slice(0, 180)} operational requirements.`,
    reasonForHiring: `Review suitable candidates for the assigned role at ${name.slice(0, 180)} and complete the configured hiring process.`,
    externalPositionCode: `${code}_${client.id}_POS_${Date.now().toString(36).toUpperCase()}`,
  }
}

export function applyRecruitmentRequestDefaults(values: SaveRecruitmentRequisition, defaults: RecruitmentRequestDefaults, previous?: RecruitmentRequestDefaults): SaveRecruitmentRequisition {
  if (values.id) return values
  const result = { ...values }
  for (const field of Object.keys(defaults) as Array<keyof RecruitmentRequestDefaults>) {
    if (!values[field]?.trim() || previous && values[field] === previous[field]) result[field] = defaults[field]
  }
  return result
}

/** Display metadata for a browser draft; it is never used as a saved request ID. */
export function previewRecruitmentRequisition(values: SaveRecruitmentRequisition, clientName = ''): RecruitmentRequisition {
  return { ...values, id: Number(values.id || 0), clientId: Number(values.clientId || 0), clientName,
    rfrNumber: values.id ? `Request #${values.id}` : 'Browser draft', requestDate: values.requestDate || '',
    requestedByEmployeeId: Number(values.requestedByEmployeeId || 0), requestedByName: '', branchName: '', replacementEmployeeName: '',
    budgetAmount: Number(values.budgetAmount || 0), status: 'Draft', createdAt: '', updatedAt: '' }
}
