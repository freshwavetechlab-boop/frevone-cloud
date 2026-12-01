export type OfferTermsInput = { annualCtc?: number; joining?: string; expiry?: string; currency?: string; warnings: string[] }

/** Explicit labels only. Anything missing/ambiguous goes through the typed questions. */
export function parseOfferTermsInput(input: string, year: number): OfferTermsInput {
  const result: OfferTermsInput = { warnings: [] }
  const amounts = [...input.matchAll(/\b(?:ctc|annual(?:\s+ctc)?|salary)\s*[:=]?\s*(?:(?:INR|Rs\.?|₹)\s*)?(-?\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|l|crores?|cr|k)?\b/gi)]
  const bare = /^\s*(-?\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|l|crores?|cr|k)?\s*$/i.exec(input)
  const amount = amounts.length === 1 ? amounts[0] : amounts.length === 0 ? bare : null
  if (amount) {
    const unit = (amount[2] || '').toLowerCase(), multiplier = /^(?:l|lac|lakh)/.test(unit) ? 100000 : /^(?:cr|crore)/.test(unit) ? 10000000 : unit === 'k' ? 1000 : 1
    const value = Number(amount[1].replaceAll(',', '')) * multiplier
    const unsupportedUnit = !amount[2] && /^\s*(?!INR\b|USD\b|EUR\b|GBP\b|AED\b|AUD\b|CAD\b|joining\b|expiry\b|expires?\b)[A-Za-z]+/i.test(input.slice((amount.index || 0) + amount[0].length))
    const monthly = /\bmonthly\s+(?:ctc|salary)|\b(?:per\s+month|p\.?m\.?)\b/i.test(input)
    if (!monthly && !unsupportedUnit && Number.isFinite(value) && value >= 0 && value <= 1e9 && Math.abs(value * 100 - Math.round(value * 100)) < .00001) result.annualCtc = Math.round(value * 100) / 100
    else result.warnings.push('Annual CTC needs a valid non-negative amount with at most two decimal places.')
  } else if (amounts.length > 1 || /\bctc\b/i.test(input)) result.warnings.push('Confirm one annual CTC in the numeric question.')
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const parseDate = (value: string) => {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim()), written = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})(?:[\s,-]+(\d{4}))?$/.exec(value.trim())
    const y = iso ? Number(iso[1]) : written?.[3] ? Number(written[3]) : year
    const month = iso ? Number(iso[2]) : written ? months.indexOf(written[2].toLowerCase().slice(0, 3)) + 1 : 0
    const day = iso ? Number(iso[3]) : written ? Number(written[1]) : 0
    const date = new Date(Date.UTC(y, month - 1, day))
    return month > 0 && date.getUTCFullYear() === y && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : undefined
  }
  for (const [field, label] of [['joining', 'joining(?:\\s+date)?'], ['expiry', '(?:expiry|expires?)(?:\\s+date)?']] as const) {
    const matches = [...input.matchAll(new RegExp(`\\b${label}\\s*[:=]?\\s*(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[\\s-]+[A-Za-z]{3,9}(?:[\\s,-]+\\d{4})?)`, 'gi'))]
    if (matches.length === 1) result[field] = parseDate(matches[0][1])
    if (new RegExp(label, 'i').test(input) && !result[field]) result.warnings.push(`Confirm the ${field} date using its date input.`)
  }
  const currencies = [...new Set((input.match(/\b(?:INR|USD|EUR|GBP|AED|AUD|CAD)\b/gi) || []).map(value => value.toUpperCase()))]
  if (currencies.length === 1) result.currency = currencies[0]
  if (currencies.length > 1) result.warnings.push('More than one currency was supplied; choose the currency explicitly.')
  return result
}
