/** The saved policy sentinel is a wildcard, never an employee department/designation. */
export const attendancePolicyFilters = (values: string[]) => {
  const trimmed = values.map(value => value.trim()).filter(Boolean)
  if (trimmed.some(value => value.toLowerCase() === 'all')) return []
  return [...new Set(trimmed)].sort((a, b) => a.localeCompare(b))
}
export const matchesAttendancePolicyValue = (values: string[], value?: string | null) => {
  const filters = attendancePolicyFilters(values)
  return !filters.length || filters.some(filter => filter.toLowerCase() === (value || '').trim().toLowerCase())
}
