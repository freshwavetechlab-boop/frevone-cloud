import type { OfferMailCompose } from '../services/recruitmentOfferMailService'

export function mailAddressTokens(values: string[]): string[] {
  return [...new Set(values.flatMap(value => value.split(/[,;\s]+/)).map(value => value.trim().toLowerCase()).filter(Boolean))]
}
export function offerMailComposeError(compose: OfferMailCompose): string {
  const addresses = [...compose.cc, ...compose.bcc]
  if (addresses.length > 100) return 'Use up to 100 Cc and Bcc recipients in total.'
  if (addresses.some(value => value.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value))) return 'Enter a valid email address in Cc and Bcc.'
  if (!compose.subject?.trim()) return 'Enter an email subject.'
  if (compose.subject.length > 500 || /[\r\n]/.test(compose.subject)) return 'The subject must be one line, up to 500 characters.'
  if (!compose.body?.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim()) return 'Write an email message.'
  if (new TextEncoder().encode(compose.body).length > 1_000_000) return 'The email message must be 1 MB or less.'
  return ''
}

// Existing employee-message templates can also personalize an external offer.
// Keep the tokens until the server renders each candidate's private email.
export function candidateMailTemplate(value: string): string {
  const aliases: Record<string, string> = { employeename: 'candidateName', employeefirstname: 'candidateFirstName', employeecode: 'candidateCode', workemail: 'recipientEmail', employeeworkemail: 'recipientEmail', designation: 'positionTitle' }
  return value.replace(/{{\s*([A-Za-z][A-Za-z0-9]*)\s*}}/g, (token, key: string) => aliases[key.toLowerCase()] ? `{{${aliases[key.toLowerCase()]}}}` : token)
}
