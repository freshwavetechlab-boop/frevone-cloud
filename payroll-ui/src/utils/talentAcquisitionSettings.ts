export const talentAcquisitionSettings = [
  { key: 'general', label: 'Recruitment settings' },
  { key: 'pipelines', label: 'Pipelines' },
  { key: 'ats', label: 'ATS & skills' },
  { key: 'templates', label: 'Hiring templates' },
  { key: 'forms', label: 'Candidate forms' },
  { key: 'email', label: 'Email triggers' },
  { key: 'assistants', label: 'Assistants' },
] as const
export type TalentAcquisitionSetting = typeof talentAcquisitionSettings[number]['key']
export function talentAcquisitionSetting(value?: string): TalentAcquisitionSetting {
  return talentAcquisitionSettings.find(item => item.key === value)?.key ?? 'general'
}
export function talentAcquisitionSettingsPath(section: TalentAcquisitionSetting, clientId = 0) {
  return `/settings/talent-acquisition/${section}${clientId > 0 ? `?clientId=${clientId}` : ''}`
}
