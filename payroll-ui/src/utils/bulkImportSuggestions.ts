import type { ImportPreviewData } from './importPreview'
import { autoMapBulkImportColumns, employeeCodeSourceColumns, normalizeBulkImportHeader, type BulkImportDefinition, type BulkImportFieldDefinition, type BulkImportMapping } from './smartBulkImport'

export type BulkMappingSuggestion = { targetCode: string; columnIndex: number; confidence: number; reason: string }
export type BulkMappingColumnEvidence = { columnIndex: number; sourceHeader: string; hasNumbers: boolean; hasText: boolean; hasFormula: boolean }

// The provider receives headers and boolean shape evidence, never employee rows.
export function bulkImportMappingEvidence(sheet: ImportPreviewData): BulkMappingColumnEvidence[] {
  return sheet.headers.map((sourceHeader, columnIndex) => {
    let hasNumbers = false, hasText = false, hasFormula = false
    for (const row of sheet.rows.slice(0, 100)) {
      const value = String(row[columnIndex] ?? '').trim()
      if (!value) continue
      if (value.startsWith('=')) hasFormula = true
      else if (/^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)$/.test(value)) hasNumbers = true
      else hasText = true
    }
    return { columnIndex, sourceHeader, hasNumbers, hasText, hasFormula }
  })
}

const words = (value: string): string[] => value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/&/g, ' and ').match(/[a-z]+|\d+/g) ?? []
const commonSalaryWords = new Set(['allowance', 'allowances', 'amount', 'monthly', 'month', 'new', 'old', 'rate', 'input', 'raw', 'per'])
const namesFor = (field: BulkImportFieldDefinition) => [field.code, field.header.replace(/\[[^\]]+\]/g, ''), field.label, ...(field.aliases ?? [])].filter(Boolean)
const earnedHeader = (header: string) => /\b(?:earned|payable|paid|net|gross|total|invoice|ctc|increment|arrears?)\b/i.test(words(header).join(' '))
const periodWords = (header: string) => new Set([...words(header).filter(word => ['old', 'new', 'previous', 'revised'].includes(word)), ...(normalizeBulkImportHeader(header).match(/period[12]/g) ?? [])])
const communicationAmount = (header: string) => /^(?:communication|telephonic|telephone|tel)(?:charges?|allowances?|allow|amount|monthly|reimbursement)?$/.test(normalizeBulkImportHeader(header))
const communicationField = (field: BulkImportFieldDefinition) => field.code.startsWith('SALARY_INPUT:') && namesFor(field).some(communicationAmount)

function identityDomain(header: string): string | undefined {
  const key = normalizeBulkImportHeader(header)
  if (key.includes('ifsc')) return 'ifsc'
  if (/(?:aadhaar|aadhar|adhar)/.test(key) || key === 'uid') return 'aadhaar'
  if (key.startsWith('pan') || key === 'permanentaccountnumber') return 'pan'
  if (key.startsWith('uan') || key.startsWith('pfuan')) return 'uan'
  if (/^(?:esic|esi)(?:no|number|id)$/.test(key)) return 'esic'
  if (key.includes('email') || /^(?:work|office|official|company|manager)?mail(?:id|address)?$/.test(key)) return 'email'
  if (!communicationAmount(header) && /^(?:mobile|phone|contactnumber|telephone(?:no|number))/.test(key)) return 'mobile'
  if (/(?:bankaccount|bankac|accountno|accountnum)/.test(key) && !/(?:holder|beneficiary|name)/.test(key)) return 'bankaccount'
  if (/^(?:bank|bankname|nameofbank)$/.test(key)) return 'bankname'
  if (key === 'employeeid' || key === 'internalemployeeid') return 'employeeid'
  if (/^(?:employee|emp|staff|personnel)(?:code|no|number|id|identifier|ref|reference)$/.test(key)
    || /^(?:old|new|current)employeecode$/.test(key)) return 'employeecode'
  return undefined
}

function targetIdentityDomain(field: BulkImportFieldDefinition) {
  const known: Record<string, string> = { EmployeeCode: 'employeecode', EmployeeId: 'employeeid', Pan: 'pan', Aadhaar: 'aadhaar', UanNumber: 'uan', EsicNumber: 'esic', Ifsc: 'ifsc', WorkEmail: 'email', ReportingManagerEmail: 'email', Mobile: 'mobile', BankAccountNo: 'bankaccount', BankName: 'bankname' }
  return known[field.code] ?? (field.code.startsWith('CUSTOM:') ? identityDomain(field.label) : undefined)
}

function similarity(left: string, right: string): number {
  if (left === right) return 1
  if (!left || !right || Math.min(left.length, right.length) < 4 || Math.abs(left.length - right.length) > Math.max(left.length, right.length) * .32) return 0
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i++) {
    const current = [i]
    for (let j = 1; j <= right.length; j++) current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(left[i - 1] !== right[j - 1]))
    previous = current
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length)
}

function nameScore(source: string, target: string) {
  const direct = similarity(normalizeBulkImportHeader(source).slice(0, 120), normalizeBulkImportHeader(target).slice(0, 120))
  const meaningful = (text: string) => words(text).filter(word => !commonSalaryWords.has(word)
    && !(word.length >= 5 && similarity(word, 'allowance') >= .84)).join('')
  return Math.max(direct, similarity(meaningful(source).slice(0, 120), meaningful(target).slice(0, 120)) * .96)
}

function baseScore(header: string, field: BulkImportFieldDefinition) {
  if (communicationAmount(header) && communicationField(field)) return .98
  return Math.max(0, ...namesFor(field).map(name => nameScore(header, name)))
}

function contributionDirectionMatches(header: string, field: BulkImportFieldDefinition) {
  const source = words(header), target = namesFor(field).flatMap(words)
  const sourceEmployer = source.includes('employer') || source.includes('er'), targetEmployer = target.includes('employer') || target.includes('er')
  return !(sourceEmployer && !targetEmployer || source.includes('employee') && targetEmployer)
}

function scoreLookup(sheet: ImportPreviewData) {
  const cache = new Map<string, number>()
  return (index: number, field: BulkImportFieldDefinition) => {
    const key = `${field.code}\0${index}`
    if (!cache.has(key)) cache.set(key, baseScore(sheet.headers[index], field))
    return cache.get(key)!
  }
}

function canSuggest(sheet: ImportPreviewData, definition: BulkImportDefinition, field: BulkImportFieldDefinition, sourceIndex: number, score: ReturnType<typeof scoreLookup>) {
  const header = sheet.headers[sourceIndex], normalized = normalizeBulkImportHeader(header), tokens = words(header), text = tokens.join(' ')
  const isEmployee = definition.moduleCode === 'EMPLOYEE'
  if (isEmployee && /\[SALARY_(?:CALC|PREVIEW):[^\]]+\]\s*$/i.test(header)) return false
  if (!normalized || normalized === 'ctc' || /^(?:amount|allowances?|salary|rate|total)$/.test(normalized)) return false
  if (isEmployee) {
    const sourceDomain = identityDomain(header), targetDomain = targetIdentityDomain(field)
    if (sourceDomain && sourceDomain !== targetDomain) return false
    if (field.code === 'EmployeeId' && normalized !== 'employeeid') return false
    if (field.code === 'EmployeeCode') {
      if (sourceDomain !== 'employeecode') return false
      if (normalized === 'employeeid' && definition.fields.some(item => item.code === 'EmployeeId')) return false
      // Existing client-code evidence is resolved by the exact mapper locally.
      // A model cannot decide between legacy and current code columns.
      if (employeeCodeSourceColumns(sheet.headers, definition).length > 1) return false
    }
    if (field.code === 'FirstName' && /^(?:name|fullname|employeename|empname|candidatename)$/.test(normalized)) return false
    if (field.code === 'LastName' && /^(?:name|fullname|employeename|empname|candidatename)$/.test(normalized)) return false
    if (field.code === 'WorkLocationId' && !/^(?:worklocationid|locationid)$/.test(normalized)) return false
    if (field.code === 'ReportingManagerUserId' && !/^(?:reportingmanageruserid|manageruserid)$/.test(normalized)) return false
    if (field.code === 'SalaryTemplateId' && !/^(?:salarytemplateid|salarystructureid)$/.test(normalized)) return false
    if (field.code === 'SalaryJson' && normalized !== 'salaryjson') return false
    if (field.code === 'Pan' && !normalized.includes('pan')) return false
    if (field.code === 'UanNumber' && !normalized.includes('uan')) return false
    if (field.code === 'Aadhaar' && !/(?:aadha?r|adha?r|uid)/.test(normalized)) return false
    if (field.code === 'Ifsc' && !normalized.includes('ifsc')) return false
    if (field.code === 'AnnualCtc' && !/\b(?:annual|annually|yearly|year|annum)\b/.test(text)) return false
    if (field.code === 'MonthlyCtc' && !/\b(?:monthly|month)\b/.test(text)) return false
    if (field.code === 'AnnualCtc' && /\bmonth(?:ly)?\b/.test(text) || field.code === 'MonthlyCtc' && /\b(?:annual|yearly|annum)\b/.test(text)) return false
  }
  if (field.code.startsWith('SALARY_INPUT:')) {
    if (earnedHeader(header)) return false
    if (!contributionDirectionMatches(header, field)) return false
    if (communicationAmount(header) && communicationField(field) && definition.fields.filter(communicationField).length > 1) return false
    const daily = field.description === 'Daily rate'
    if (!daily && /\b(?:daily|day|days|hourly|hour|hours)\b/.test(text)) return false
    if (daily && /\bmonth(?:ly)?\b/.test(text)) return false
    const sourcePeriod = periodWords(header), targetPeriod = periodWords(field.label)
    if ([...sourcePeriod].some(word => !targetPeriod.has(word))) return false
    // Duplicate captions and near-identical monthly/earned captions without an
    // explicit monthly basis stay open for a source-column choice.
    if (!/\bmonthly\b/.test(text)) {
      if (sheet.headers.some((other, index) => index !== sourceIndex && !earnedHeader(other) && contributionDirectionMatches(other, field) && score(index, field) >= .80)) return false
    }
  }
  return true
}

export function mergeBulkImportSuggestions(sheet: ImportPreviewData, definition: BulkImportDefinition, current: BulkImportMapping,
  suggestions: BulkMappingSuggestion[], protectedTargets: ReadonlySet<string> = new Set(), protectedSources: ReadonlySet<number> = new Set()): BulkImportMapping {
  const next = { ...current }, used = new Set(Object.values(current))
  const score = scoreLookup(sheet)
  const byCode = new Map(definition.fields.map(field => [field.code, field]))
  const candidates = suggestions.filter(item => item && Number.isInteger(item.columnIndex) && item.columnIndex >= 0 && item.columnIndex < sheet.headers.length
    && Number.isFinite(item.confidence) && item.confidence >= .85 && item.confidence <= 1 && byCode.has(item.targetCode)
    && next[item.targetCode] === undefined && !used.has(item.columnIndex) && !protectedTargets.has(item.targetCode) && !protectedSources.has(item.columnIndex)
    && canSuggest(sheet, definition, byCode.get(item.targetCode)!, item.columnIndex, score))
  // Contradictory suggestions are left for review rather than order-dependent.
  for (const candidate of candidates) {
    if (candidates.filter(item => item.targetCode === candidate.targetCode || item.columnIndex === candidate.columnIndex).length !== 1) continue
    next[candidate.targetCode] = candidate.columnIndex
    used.add(candidate.columnIndex)
  }
  return next
}

export function suggestBulkImportMappings(sheet: ImportPreviewData, definition: BulkImportDefinition, current: BulkImportMapping = {}, existingEmployeeCodes: readonly string[] = []): BulkMappingSuggestion[] {
  const exact = autoMapBulkImportColumns(sheet as Parameters<typeof autoMapBulkImportColumns>[0], definition, existingEmployeeCodes)
  const suggestions: BulkMappingSuggestion[] = []
  const used = new Set(Object.values(current))
  for (const [targetCode, columnIndex] of Object.entries(exact)) {
    if (current[targetCode] === undefined && !used.has(columnIndex)) suggestions.push({ targetCode, columnIndex, confidence: 1, reason: 'Matching field name or alias' })
  }
  const baseline = { ...exact, ...current }
  const occupied = new Set(Object.values(baseline)), score = scoreLookup(sheet)
  const fields = definition.fields.filter(field => baseline[field.code] === undefined)
  for (const field of fields) {
    const ranked = sheet.headers.flatMap((_, columnIndex) => !occupied.has(columnIndex) && canSuggest(sheet, definition, field, columnIndex, score)
      ? [{ columnIndex, score: score(columnIndex, field) }] : []).sort((left, right) => right.score - left.score)
    const first = ranked[0]
    if (!first || first.score < .82 || first.score - (ranked[1]?.score ?? 0) < .06) continue
    suggestions.push({ targetCode: field.code, columnIndex: first.columnIndex, confidence: Math.min(.99, .85 + (first.score - .8) * .7), reason: 'Similar column and field names; review the match' })
  }
  // The initial exact mapper already resolves client-master code evidence. A
  // later suggestion run leaves competing managed/legacy code sources alone.
  const merged = mergeBulkImportSuggestions(sheet, definition, current, suggestions)
  return suggestions.filter(item => merged[item.targetCode] === item.columnIndex && current[item.targetCode] === undefined)
}
