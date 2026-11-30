const hasExplicitZone = (value: string) => /(?:z|[+-]\d{2}:?\d{2})$/i.test(value.trim())

// MySQL DATETIME values in this API are stored in UTC but are serialized
// without a trailing zone. Treating them as browser-local shifts every HR
// timestamp by the user's offset.
export function apiUtcDate(value: string | Date) {
  if (value instanceof Date) return value
  const source = String(value || '').trim()
  return new Date(source && !hasExplicitZone(source) ? `${source}Z` : source)
}

export function formatApiDateTime(value: string | Date) {
  const date = apiUtcDate(value)
  return Number.isNaN(date.getTime()) ? String(value || '-') : date.toLocaleString('en-IN')
}

/** An API UTC instant as a browser-local datetime-local value, without changing the instant. */
export function apiUtcDateTimeInput(value: string | Date) {
  const date = apiUtcDate(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** A local form answer is local; a value with an explicit zone already identifies its instant. */
export function localDateTimeToApiUtc(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error('Enter a valid received date and time.')
  return date.toISOString()
}
