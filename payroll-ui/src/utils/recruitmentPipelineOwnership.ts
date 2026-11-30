import type { RecruitmentPipelineStageAccessPolicy } from '../types/recruitmentOrchestration'

export const pipelineOwnershipLegend = [
  { ownerType: 'GAD', label: 'Organization team', color: '#6b4eff', description: 'Work owned by your organization team' },
  { ownerType: 'Client', label: 'Client team', color: '#c9364f', description: 'Work owned by the client team' },
  { ownerType: 'Shared', label: 'Shared', color: '#2463b4', description: 'Joint organization and client responsibility' },
  { ownerType: 'Unassigned', label: 'Owner not set', color: '#667085', description: 'Configure responsibility in Manage pipeline' },
] as const

// GAD is the persisted ownership code, not the organization's display name.
// Callers with an organization profile can supply its name without a separate
// request per stage; existing callers use the neutral shared legend.
export function getPipelineOwnershipLegend(organizationName?: string | null) {
  const name = organizationName?.trim().replace(/\s+/g, ' ')
  if (!name) return pipelineOwnershipLegend
  return pipelineOwnershipLegend.map(owner => owner.ownerType === 'GAD'
    ? { ...owner, label: `${name} team`, description: `Work owned by the ${name} team` }
    : owner.ownerType === 'Shared' ? { ...owner, description: `Joint ${name} and client responsibility` } : owner)
}

// Ownership describes responsibility. The API separately enforces explicit
// role/user grants; a color must never be treated as an access permission.
export function pipelineStageOwnership(stage?: { accessPolicy?: RecruitmentPipelineStageAccessPolicy | null; stakeholderCode?: string }, organizationName?: string | null) {
  const policy = stage?.accessPolicy
  const legend = getPipelineOwnershipLegend(organizationName)
  const owner = legend.find(row => row.ownerType === policy?.ownerType) ?? legend[3]
  const department = policy?.departmentLabel?.trim() || stage?.stakeholderCode?.trim()
  return { ...owner, label: department ? `${owner.label} · ${department}` : owner.label }
}
