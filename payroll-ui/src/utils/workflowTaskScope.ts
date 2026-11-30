export type WorkflowScopeRow = { id: number; resourceType: string; resourceId: string; payloadJson: string; clientId?: number | null }
export type WorkflowTaskScope = { clientId?: number; recruitmentOnly?: boolean }

const positiveId = (value: unknown): number | null => {
  const parsed = typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : 0
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}
export const recruitmentWorkflowResource = (value: string) => /^Recruitment[A-Za-z]+$/i.test(value)
export function workflowPayload(task: Pick<WorkflowScopeRow, 'payloadJson'>): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(task.payloadJson)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}
const field = (value: Record<string, unknown>, name: string) => Object.entries(value).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1]
export const workflowPayloadId = (task: WorkflowScopeRow, name: string) => positiveId(field(workflowPayload(task), name))

/** Global workflow masters have no client; use only explicit native snapshot ownership. */
function workflowTaskOwners(task: WorkflowScopeRow) {
  const payload = workflowPayload(task)
  const client = field(payload, 'client')
  const direct = positiveId(task.clientId)
  const snapshot = positiveId(field(payload, 'clientId'))
    || (client && typeof client === 'object' && !Array.isArray(client) ? positiveId(field(client as Record<string, unknown>, 'id')) : null)
  return { direct, snapshot }
}
export function workflowTaskClient(task: WorkflowScopeRow): number | null {
  const { direct, snapshot } = workflowTaskOwners(task)
  return direct && snapshot && direct !== snapshot ? null : direct || snapshot
}

export async function scopedWorkflowTasks<T extends WorkflowScopeRow>(rows: readonly T[], scope: WorkflowTaskScope,
  resolveUnknown?: (row: T) => Promise<number | null>): Promise<{ rows: T[]; unscopedCount: number }> {
  const candidates = rows.filter(row => !scope.recruitmentOnly || recruitmentWorkflowResource(row.resourceType))
  if (scope.clientId === undefined) return { rows: [...candidates], unscopedCount: 0 }
  if (!positiveId(scope.clientId)) return { rows: [], unscopedCount: candidates.length }
  const selected: Array<T | undefined> = new Array(candidates.length)
  let cursor = 0, unscopedCount = 0
  // Unknown-owner fallback reads are bounded; ordinary client-owned tasks need no extra request.
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= candidates.length) return
      const row = candidates[index]
      const { direct, snapshot } = workflowTaskOwners(row)
      if (direct && snapshot && direct !== snapshot) { unscopedCount++; continue }
      let owner = workflowTaskClient(row)
      if (!owner && resolveUnknown) { try { owner = positiveId(await resolveUnknown(row)) } catch { /* Stay unscoped. */ } }
      if (!owner) unscopedCount++
      else if (owner === scope.clientId) selected[index] = { ...row, clientId: owner }
    }
  }))
  return { rows: selected.filter((row): row is T => row !== undefined), unscopedCount }
}
