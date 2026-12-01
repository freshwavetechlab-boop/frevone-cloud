import type { AttachmentFieldConfiguration, EntityAttachment } from '../types/payroll'

// A document attribute can be configured in more than one recruitment form.
// Its authorized upload satisfies that same document, regardless of entrypoint.
export function candidateDocumentGroups(configurations: AttachmentFieldConfiguration[], attachments: EntityAttachment[]) {
  const key = (row: { attachmentAttributeId?: number; fieldConfigurationId?: number; id?: number }) => row.attachmentAttributeId && row.attachmentAttributeId > 0
    ? `attribute:${row.attachmentAttributeId}` : `configuration:${row.fieldConfigurationId || row.id}`
  const current = attachments.filter(file => file.isCurrent !== false && file.isDeleted !== true)
  const groups = new Map<string, AttachmentFieldConfiguration[]>()
  for (const field of configurations) {
    const group = groups.get(key(field)) || []
    group.push(field); groups.set(key(field), group)
  }
  return [...groups.entries()].map(([documentKey, fields]) => {
    const files = current.filter(file => key(file) === documentKey || fields.some(field => field.id === file.fieldConfigurationId))
    const latest = [...files].sort((a, b) => String(b.uploadedAtUtc || '').localeCompare(String(a.uploadedAtUtc || '')))[0]
    const selected = fields.find(field => field.id === latest?.fieldConfigurationId) || fields[0]
    const required = fields.some(field => field.isRequired)
    const minimum = Math.max(required ? 1 : 0, ...fields.map(field => field.minimumFileCount || 0))
    const field = { ...selected, isRequired: required, minimumFileCount: minimum, requiresVerification: fields.some(field => field.requiresVerification) }
    return { field, files, missing: files.filter(file => file.verificationStatus !== 'Rejected').length < minimum }
  })
}

// Joining uploads reuse core configurations, including fields originally used
// by Employee or a joining form. Show their authorized files without adding a
// second empty checklist or changing the original form's upload controls.
export function candidateAttachmentConfigurations(base: AttachmentFieldConfiguration[], joining: AttachmentFieldConfiguration[], files: EntityAttachment[], clientId: number) {
  const configurations = new Map(base.map(field => [field.id, field]))
  const supplementalIds = new Set<number>()
  if (clientId <= 0) return { configurations: [...configurations.values()], supplementalIds }
  for (const field of joining) {
    if (configurations.has(field.id) || !field.isActive || ![0, clientId].includes(field.clientId)) continue
    if (!files.some(file => file.fieldConfigurationId === field.id && file.clientId === clientId && file.isCurrent !== false && file.isDeleted !== true)) continue
    configurations.set(field.id, field)
    supplementalIds.add(field.id)
  }
  return { configurations: [...configurations.values()], supplementalIds }
}
