import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent } from 'react'
import { Alert, Button, Checkbox, Drawer, Empty, Input, Select, Space, Tag } from 'antd'
import { BulbOutlined, CloudUploadOutlined, DeleteOutlined, DownloadOutlined, LinkOutlined } from '@ant-design/icons'
import { parseImportSourceSheets, selectImportHeader, type ImportPreviewSheet, type ImportSourceSheet } from '../utils/importPreview'
import SmartBulkSourcePreview from './SmartBulkSourcePreview'
import EmployeeCodeGeneration from './EmployeeCodeGeneration'
import { PayrollSalaryColumnPicker } from './EmployeeSalaryColumnPicker'
import type { Component, Structure } from '../types/payroll'
import { employeeSalaryInputFields } from '../utils/employeeSalaryImport'
import { bulkImportMappingEvidence, mergeBulkImportSuggestions, suggestBulkImportMappings } from '../utils/bulkImportSuggestions'
import { suggestEmployeeBulkMapping } from '../services/employeeBulkMappingService'
import {
  autoMapBulkImportColumns,
  employeeCodeSourceColumns,
  bulkImportMappingColor,
  mapBulkImportColumn,
  normalizeBulkImportHeader,
  inferEmployeeCodeDigits,
  materializeBulkImportNameSplit,
  nextEmployeeCodePreview,
  prepareMappedBulkImport,
  type BulkImportDefinition,
  type BulkImportMapping,
  type BulkImportNameSplitStrategy,
  type BulkImportOperation,
  type MaterializedBulkImportNameSplit,
  type PreparedBulkImport
} from '../utils/smartBulkImport'
import './SmartBulkUploadMapper.css'

type ImportMode = 'mapped' | 'template' | 'payroll'
type Connector = { code: string; path: string; color: string }
type SheetNameSplit = Omit<MaterializedBulkImportNameSplit, 'sheet'> & { originalSheet: ImportPreviewSheet }

type Props = {
  open: boolean
  definition: BulkImportDefinition
  onCancel: () => void
  onPrepared: (result: PreparedBulkImport) => void | Promise<void>
  onTemplateFile?: (file: File, operation: BulkImportOperation, salaryContext?: { templateId: string }) => void | Promise<void>
  onDownloadTemplate?: (operation?: BulkImportOperation, selectedFieldCodes?: string[], salaryTemplateId?: string) => void
  onDownloadPayrollTemplate?: (operation: BulkImportOperation, templateId: string, selectedColumnIds: string[]) => Promise<void>
  onPayrollTemplateFile?: (file: File, operation: BulkImportOperation, salaryContext: { templateId: string }) => Promise<void>
  onCreateSalaryTemplate?: () => void
  clientCode?: string
  clientId?: number
  existingEmployeeCodes?: string[]
  initialSalaryTemplateId?: string
  initialOperation?: BulkImportOperation
  salaryTemplates: Structure[]
  salaryComponents: Component[]
  salaryLoading: boolean
  resolveEmployeeCodesOnReview?: boolean
}

export default function SmartBulkUploadMapper(p: Props) {
  const reviewStatusId = useId()
  const [mode, setMode] = useState<ImportMode>('mapped')
  const [operation, setOperation] = useState<BulkImportOperation>(p.resolveEmployeeCodesOnReview ? 'upsert' : p.initialOperation ?? 'insert')
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const [templateFile, setTemplateFile] = useState<File | null>(null)
  const [payrollFile, setPayrollFile] = useState<File | null>(null)
  const [salaryTemplateId, setSalaryTemplateId] = useState<string>()
  const [sourceSheets, setSourceSheets] = useState<ImportSourceSheet[]>([])
  const [sheets, setSheets] = useState<ImportPreviewSheet[]>([])
  const [activeSheetIndex, setActiveSheetIndex] = useState(0)
  const [mappings, setMappings] = useState<BulkImportMapping>({})
  const [selectedSource, setSelectedSource] = useState<number | null>(null)
  const [sourceSearch, setSourceSearch] = useState('')
  const [targetSearch, setTargetSearch] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sourcePreviewOpen, setSourcePreviewOpen] = useState(false)
  const [connectors, setConnectors] = useState<Connector[]>([])
  const [generateEmployeeCodes, setGenerateEmployeeCodes] = useState(false)
  const [employeeCodeDigits, setEmployeeCodeDigits] = useState(5)
  const [sheetNameSplits, setSheetNameSplits] = useState<Record<number, SheetNameSplit>>({})
  const [templateFields, setTemplateFields] = useState<string[]>(p.definition.fields.map(field => field.code))
  const [suggesting, setSuggesting] = useState(false)
  const [suggestionNotice, setSuggestionNotice] = useState('')
  const [suggestedTargets, setSuggestedTargets] = useState<Set<string>>(new Set())
  const suggestionGeneration = useRef(0)
  const suggestionAbort = useRef<AbortController | null>(null)
  const protectedTargets = useRef(new Set<string>())
  const protectedSources = useRef(new Set<number>())
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const wasOpenRef = useRef(false)
  const templateChosen = useRef(false)
  const templateFieldChoices = useRef(new Map<string, { seen: Set<string>; selected: Set<string> }>())
  const profileFieldsSeen = useRef(new Set(p.definition.fields.map(field => field.code)))
  const sourceRefs = useRef(new Map<number, HTMLDivElement>())
  const targetRefs = useRef(new Map<string, HTMLDivElement>())
  const activeSheet = sheets[activeSheetIndex]
  const activeSource = sourceSheets[activeSheetIndex]
  const headerRowOptions = useMemo(() => activeSource?.rows.map(row => ({ value: row.rowNumber, label: `Row ${row.rowNumber}` })) ?? [], [activeSource])
  const activeNameSplit = sheetNameSplits[activeSheetIndex]
  const definitionFor = useCallback((template?: Structure): BulkImportDefinition => {
    if (!template) return p.definition
    const fields = p.definition.fields.filter(field => !['SalaryJson', 'SalaryTemplate', 'SalaryTemplateId'].includes(field.code))
    return { ...p.definition, fields: [...fields, ...employeeSalaryInputFields(template, p.salaryComponents)] }
  }, [p.definition, p.salaryComponents])
  const availableSalaryTemplates = p.salaryTemplates.filter(template => template.active !== false && !!template.id && template.lines.length > 0)
  const salaryTemplate = availableSalaryTemplates.find(template => String(template.id) === salaryTemplateId)
  const definition = useMemo(() => definitionFor(salaryTemplate), [definitionFor, salaryTemplate])
  const onboarding = operation !== 'update'
  const salarySetupPending = onboarding && p.salaryLoading
  const missingSalarySetup = onboarding && !p.salaryLoading && !availableSalaryTemplates.length
  const salaryIntakeBlocked = onboarding && (p.salaryLoading || !salaryTemplate)
  const suggestionContext = useRef({ open: p.open, clientId: p.clientId, sourceFile, sheet: activeSheet, definition, salaryTemplateId, operation, mode })
  suggestionContext.current = { open: p.open, clientId: p.clientId, sourceFile, sheet: activeSheet, definition, salaryTemplateId, operation, mode }

  const cancelSuggestions = useCallback((clearNotice = true) => {
    suggestionGeneration.current++
    suggestionAbort.current?.abort()
    suggestionAbort.current = null
    setSuggesting(false)
    if (clearNotice) setSuggestionNotice('')
  }, [])

  // A later response belongs only to the exact open file/header/template context.
  // Manual edits cancel synchronously in their own handlers below.
  useEffect(() => {
    cancelSuggestions()
    setSuggestedTargets(new Set())
    return () => { suggestionGeneration.current++; suggestionAbort.current?.abort() }
  }, [p.open, p.clientId, sourceFile, activeSheet, definition, salaryTemplateId, operation, mode, cancelSuggestions])

  const reset = useCallback(() => {
    templateChosen.current = false
    setMode('mapped')
    setOperation(p.resolveEmployeeCodesOnReview ? 'upsert' : p.initialOperation ?? 'insert')
    setSourceFile(null)
    setTemplateFile(null)
    setPayrollFile(null)
    setSalaryTemplateId(undefined)
    setSourceSheets([])
    setSheets([])
    setActiveSheetIndex(0)
    setMappings({})
    setSelectedSource(null)
    setSourceSearch('')
    setTargetSearch('')
    setError('')
    setBusy(false)
    setSourcePreviewOpen(false)
    setConnectors([])
    setGenerateEmployeeCodes(false)
    setEmployeeCodeDigits(inferEmployeeCodeDigits(p.clientCode ?? '', p.existingEmployeeCodes ?? []))
    setSheetNameSplits({})
    setTemplateFields(p.definition.fields.map(field => field.code))
    templateFieldChoices.current.clear()
    profileFieldsSeen.current = new Set(p.definition.fields.map(field => field.code))
    cancelSuggestions()
    setSuggestedTargets(new Set())
    protectedTargets.current.clear()
    protectedSources.current.clear()
    sourceRefs.current.clear()
    targetRefs.current.clear()
  }, [p.clientCode, p.definition.fields, p.existingEmployeeCodes, p.initialOperation, p.resolveEmployeeCodesOnReview, cancelSuggestions])

  useEffect(() => {
    if (p.open && !wasOpenRef.current) reset()
    wasOpenRef.current = p.open
  }, [p.open, reset])
  useEffect(() => { setPayrollFile(null) }, [operation, salaryTemplateId, p.clientId])

  useEffect(() => {
    const key = salaryTemplate ? String(salaryTemplate.id) : ''
    const choice = templateFieldChoices.current.get(key) || { seen: new Set<string>(), selected: new Set<string>() }
    const salaryCodes = definition.fields.filter(field => field.code.startsWith('SALARY_INPUT:')).map(field => field.code)
    for (const code of salaryCodes) { if (!choice.seen.has(code)) choice.selected.add(code); choice.seen.add(code) }
    templateFieldChoices.current.set(key, choice)
    const newProfile = definition.fields.filter(field => !field.code.startsWith('SALARY_INPUT:') && !profileFieldsSeen.current.has(field.code)).map(field => field.code)
    for (const field of definition.fields) if (!field.code.startsWith('SALARY_INPUT:')) profileFieldsSeen.current.add(field.code)
    const available = new Set(definition.fields.map(field => field.code))
    setTemplateFields(current => {
      const next = [...new Set([...current.filter(code => available.has(code) && !code.startsWith('SALARY_INPUT:')), ...newProfile, ...salaryCodes.filter(code => choice.selected.has(code))])]
      return current.length === next.length && current.every((code, index) => code === next[index]) ? current : next
    })
  }, [definition, salaryTemplate])
  const chooseTemplateFields = (fields: string[]) => {
    const key = salaryTemplate ? String(salaryTemplate.id) : ''
    const choice = templateFieldChoices.current.get(key) || { seen: new Set<string>(), selected: new Set<string>() }
    choice.selected = new Set(fields.filter(code => code.startsWith('SALARY_INPUT:')))
    templateFieldChoices.current.set(key, choice)
    setTemplateFields(fields)
  }

  const mappedSourceColumns = useMemo(() => new Set(Object.values(mappings)), [mappings])
  const chooseEmployeeCodeSource = activeSheet && mappings.EmployeeCode === undefined && employeeCodeSourceColumns(activeSheet.headers, definition).length > 1
  const missingRequired = useMemo(() => definition.fields.filter(field => field.required && !(field.requiredForNew && operation === 'update') && mappings[field.code] === undefined && !(field.code === 'EmployeeCode' && !chooseEmployeeCodeSource && (p.resolveEmployeeCodesOnReview || generateEmployeeCodes && operation !== 'update'))), [generateEmployeeCodes, chooseEmployeeCodeSource, mappings, operation, definition.fields, p.resolveEmployeeCodesOnReview])
  const salaryReviewProblem = salaryIntakeBlocked
    ? p.salaryLoading ? 'Wait for this client’s salary templates to finish loading.' : 'Choose a saved salary template before reviewing these employees.'
    : ''
  // A row count is not readiness. The button, handler and visible status use the same prerequisites.
  const mappedReviewProblem = busy ? 'Preparing the spreadsheet for review…'
    : suggesting ? 'Mapping suggestions are still being checked. Wait, or cancel the AI check to review the current mappings.'
      : salaryReviewProblem || (!sourceFile ? 'Choose an Excel or CSV file to review.'
        : !activeSheet?.rows.length ? 'Choose a worksheet and header row containing employee data.'
          : !Object.keys(mappings).length ? 'Map at least one source column before reviewing.'
            : missingRequired.length ? `Map required fields: ${missingRequired.map(field => field.label).join(', ')}.` : '')
  const templateReviewProblem = busy ? 'Preparing the spreadsheet for review…'
    : salaryReviewProblem || (!templateFile ? 'Choose the completed HRMS template to review.'
      : !p.onTemplateFile ? 'Template review is not available in this import.' : '')
  const payrollReviewProblem = busy ? 'Preparing payroll data…'
    : p.salaryLoading ? 'Wait for this client’s salary templates to load.'
      : !salaryTemplate ? 'Choose the saved salary template for payroll data.'
        : !payrollFile ? 'Choose the completed payroll-related template.'
          : !p.onPayrollTemplateFile ? 'Payroll template review is unavailable.' : ''
  const reviewProblem = mode === 'mapped' ? mappedReviewProblem : mode === 'payroll' ? payrollReviewProblem : templateReviewProblem
  const sourceColumns = useMemo(() => (activeSheet?.headers ?? []).map((header, index) => ({
    index,
    header: header.trim() || `Unnamed column ${index + 1}`,
    samples: uniqueSamples(activeSheet?.rows ?? [], index)
  })), [activeSheet])
  const visibleSources = sourceColumns.filter(column => matchesSearch([column.header, ...column.samples], sourceSearch))
  const visibleTargets = definition.fields.filter(field => matchesSearch([field.label, field.header, field.group, field.type, ...(field.aliases ?? [])], targetSearch))
  const groups = Array.from(new Set(visibleTargets.map(field => field.group)))

  const calculateConnectors = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) { setConnectors([]); return }
    const canvasRect = canvas.getBoundingClientRect()
    const next: Connector[] = []
    for (const [code, sourceIndex] of Object.entries(mappings)) {
      const source = sourceRefs.current.get(sourceIndex)
      const target = targetRefs.current.get(code)
      if (!source || !target) continue
      const sourceRect = source.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const startX = sourceRect.right - canvasRect.left
      const startY = sourceRect.top + sourceRect.height / 2 - canvasRect.top
      const endX = targetRect.left - canvasRect.left
      const endY = targetRect.top + targetRect.height / 2 - canvasRect.top
      const bend = Math.max(34, (endX - startX) * 0.48)
      const fieldIndex = definition.fields.findIndex(field => field.code === code)
      next.push({ code, color: bulkImportMappingColor(fieldIndex), path: `M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX} ${endY}` })
    }
    setConnectors(next)
  }, [mappings, definition.fields])

  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(calculateConnectors)
    const observer = new ResizeObserver(calculateConnectors)
    if (canvasRef.current) observer.observe(canvasRef.current)
    window.addEventListener('resize', calculateConnectors)
    return () => { window.cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', calculateConnectors) }
  }, [calculateConnectors, sourceSearch, targetSearch, activeSheetIndex])

  const loadSourceFile = async (file: File) => {
    if (salaryIntakeBlocked || busy) return
    cancelSuggestions()
    protectedTargets.current.clear(); protectedSources.current.clear()
    setBusy(true); setError('')
    try {
      const sources = (await parseImportSourceSheets(file)).filter(sheet => sheet.rows.length > 1)
      if (!sources.length) throw new Error('No worksheet with a header row and data was found.')
      const parsed = sources.map(sheet => selectImportHeader(sheet, sheet.rows[0].rowNumber))
      setSourceFile(file)
      setSourceSheets(sources)
      setSheets(parsed)
      setSheetNameSplits({})
      setActiveSheetIndex(0)
      setMappings(autoMapBulkImportColumns(parsed[0], definition, p.existingEmployeeCodes))
      setSelectedSource(null)
    } catch (cause) {
      setSourceFile(null); setSourceSheets([]); setSheets([]); setSheetNameSplits({}); setMappings({})
      setError(cause instanceof Error ? cause.message : 'The spreadsheet could not be read.')
    } finally { setBusy(false) }
  }

  const changeSheet = (index: number) => {
    cancelSuggestions()
    protectedTargets.current.clear(); protectedSources.current.clear()
    setActiveSheetIndex(index)
    const nextMappings = autoMapBulkImportColumns(sheets[index], definition, p.existingEmployeeCodes)
    setMappings(nextMappings)
    setSelectedSource(null)
    setError('')
  }

  const changeHeaderRow = (rowNumber: number) => {
    if (!activeSource || rowNumber === activeSheet.headerRow) return
    cancelSuggestions()
    protectedTargets.current.clear(); protectedSources.current.clear()
    const sheet = selectImportHeader(activeSource, rowNumber)
    setSheets(current => current.map((item, index) => index === activeSheetIndex ? sheet : item))
    setSheetNameSplits(current => Object.fromEntries(Object.entries(current).filter(([index]) => Number(index) !== activeSheetIndex)))
    setMappings(autoMapBulkImportColumns(sheet, definition, p.existingEmployeeCodes))
    setSelectedSource(null)
    setError('')
  }

  const headerRowSelector = (testId: string) => <label className="smart-bulk-header-row">
    <span>Header row</span>
    <Select aria-label="Header row" data-testid={testId} showSearch optionFilterProp="label" disabled={busy}
      value={activeSheet?.headerRow} options={headerRowOptions} onChange={changeHeaderRow} />
  </label>

  const changeSalaryTemplate = (id?: string) => {
    cancelSuggestions()
    protectedTargets.current = new Set([...protectedTargets.current].filter(code => !code.startsWith('SALARY_INPUT:')))
    templateChosen.current = true
    const nextTemplate = availableSalaryTemplates.find(template => String(template.id) === id)
    const nextDefinition = definitionFor(nextTemplate)
    setSalaryTemplateId(id)
    setSelectedSource(null)
    setError('')
    // Ordinary identity and profile mappings remain usable when the salary basis changes.
    const keep = new Set(nextDefinition.fields.filter(field => !field.code.startsWith('SALARY_INPUT:')).map(field => field.code))
    const next = Object.fromEntries(Object.entries(mappings).filter(([code]) => keep.has(code)))
    if (nextTemplate && activeSheet) {
      const used = new Set(Object.values(next))
      const suggestions = autoMapBulkImportColumns(activeSheet, nextDefinition, p.existingEmployeeCodes)
      for (const [code, index] of Object.entries(suggestions)) {
        if (code.startsWith('SALARY_INPUT:') && !used.has(index)) next[code] = index
      }
    }
    setMappings(next)
  }

  useEffect(() => {
    if (p.open && !busy && !templateChosen.current && p.initialSalaryTemplateId &&
        availableSalaryTemplates.some(template => String(template.id) === p.initialSalaryTemplateId)) {
      changeSalaryTemplate(p.initialSalaryTemplateId)
    }
  }, [p.open, busy, p.salaryTemplates, p.initialSalaryTemplateId])

  const salaryMappingControls = <div className="smart-bulk-salary-controls">
    <label><span>Salary template</span>
      <Select aria-label="Salary template for mapping" placeholder="Choose to map salary inputs" allowClear showSearch optionFilterProp="label"
        loading={p.salaryLoading} disabled={busy} value={salaryTemplate?.id.toString()} onChange={changeSalaryTemplate}
        options={availableSalaryTemplates.map(template => ({ value: String(template.id), label: template.name }))}
        notFoundContent={p.salaryLoading ? 'Loading templates…' : 'No matching saved salary template'} />
    </label>
    {salaryTemplate && <small>Map recurring amounts per employee. A blank keeps the saved amount or uses the template default. Enter 0 to pay zero.</small>}
  </div>

  const mapColumn = (sourceIndex: number, targetCode: string) => {
    protectManualMapping(sourceIndex, targetCode)
    setMappings(current => mapBulkImportColumn(current, targetCode, sourceIndex))
    setSelectedSource(null)
    setError('')
  }

  const unmapTarget = (targetCode: string) => {
    protectManualMapping(mappings[targetCode], targetCode)
    setMappings(current => Object.fromEntries(Object.entries(current).filter(([code]) => code !== targetCode)))
  }
  const unmapSource = (sourceIndex: number) => {
    protectManualMapping(sourceIndex)
    setMappings(current => Object.fromEntries(Object.entries(current).filter(([, index]) => index !== sourceIndex)))
  }
  const targetForSource = (sourceIndex: number) => definition.fields.find(field => mappings[field.code] === sourceIndex)
  const fieldByCode = (code: string) => definition.fields.find(field => field.code === code)

  function protectManualMapping(sourceIndex?: number, targetCode?: string) {
    cancelSuggestions()
    const touched = new Set<string>()
    if (targetCode) {
      protectedTargets.current.add(targetCode); touched.add(targetCode)
      if (mappings[targetCode] !== undefined) protectedSources.current.add(mappings[targetCode])
    }
    if (sourceIndex !== undefined) {
      protectedSources.current.add(sourceIndex)
      for (const [code, index] of Object.entries(mappings)) if (index === sourceIndex) { protectedTargets.current.add(code); touched.add(code) }
    }
    setSuggestedTargets(current => new Set([...current].filter(code => !touched.has(code))))
  }

  const suggestMappings = async () => {
    if (!activeSheet || busy || suggesting || !p.open) return
    cancelSuggestions()
    const attempt = ++suggestionGeneration.current
    const controller = new AbortController()
    suggestionAbort.current = controller
    const requestedContext = suggestionContext.current
    const isCurrent = () => attempt === suggestionGeneration.current && !controller.signal.aborted
      && Object.entries(requestedContext).every(([key, value]) => Object.is(value, suggestionContext.current[key as keyof typeof requestedContext]))
    const local = suggestBulkImportMappings(activeSheet, definition, mappings, p.existingEmployeeCodes)
    const localMappings = mergeBulkImportSuggestions(activeSheet, definition, mappings, local, protectedTargets.current, protectedSources.current)
    const addedLocal = Object.keys(localMappings).filter(code => mappings[code] === undefined)
    setMappings(localMappings)
    setSuggestedTargets(current => new Set([...current, ...addedLocal]))
    setError('')
    const summary = (count: number) => `${count} suggestion${count === 1 ? '' : 's'} added · ${Math.max(0, activeSheet.headers.length - new Set(Object.values(localMappings)).size)} columns still unmapped.`
    if (definition.moduleCode !== 'EMPLOYEE' || !p.clientId) {
      setSuggestionNotice(`Header matches · ${summary(addedLocal.length)} Review the mapped columns and adjust any remaining fields.`)
      return
    }
    setSuggesting(true)
    setSuggestionNotice(`Header matches · ${addedLocal.length} added. Checking the active AI model…`)
    try {
      const result = await suggestEmployeeBulkMapping(p.clientId, {
        ...(salaryTemplateId ? { salaryTemplateId } : {}),
        columns: bulkImportMappingEvidence(activeSheet),
        currentMappings: Object.entries(localMappings).map(([targetCode, columnIndex]) => ({ targetCode, columnIndex }))
      }, controller.signal)
      if (!isCurrent()) return
      if (!result.ok || !result.data) {
        setSuggestionNotice(`Header matches · ${summary(addedLocal.length)} ${result.error || 'AI is unavailable; review these suggestions manually.'}`)
        return
      }
      const merged = mergeBulkImportSuggestions(activeSheet, definition, localMappings, result.data.suggestions, protectedTargets.current, protectedSources.current)
      const addedAi = Object.keys(merged).filter(code => localMappings[code] === undefined)
      setMappings(merged)
      setSuggestedTargets(current => new Set([...current, ...addedAi]))
      const method = result.data.method === 'ai' ? `AI${result.data.model ? ` · ${result.data.model}` : ''}` : 'Header rules'
      setSuggestionNotice(`${method} · ${addedLocal.length + addedAi.length} suggestions added · ${Math.max(0, activeSheet.headers.length - new Set(Object.values(merged)).size)} columns still unmapped. ${result.data.message}`)
    } catch {
      if (isCurrent()) setSuggestionNotice(`Header matches · ${summary(addedLocal.length)} AI is unavailable; review these suggestions manually.`)
    } finally {
      if (attempt === suggestionGeneration.current) { setSuggesting(false); suggestionAbort.current = null }
    }
  }

  const suggestionControls = <Button data-testid="smart-bulk-suggest-mapping" icon={<BulbOutlined />} loading={suggesting} disabled={busy || !activeSheet?.rows.length} onClick={() => void suggestMappings()}>Suggested mapping</Button>
  const suggestionStatus = suggestionNotice && <div className="smart-bulk-suggestion-status" data-testid="smart-bulk-suggestion-status" role="status"><div><span>{suggestionNotice}</span><small>You can change every mapping. Manual changes and skipped columns are retained.</small></div>{suggesting && <Button size="small" type="text" data-testid="smart-bulk-cancel-ai-mapping" onClick={() => { cancelSuggestions(false); setSuggestionNotice('AI check cancelled. Header suggestions remain ready for review.') }}>Cancel AI check</Button>}</div>

  const splitPreviewColumn = (sourceIndex: number, strategy: BulkImportNameSplitStrategy) => {
    if (!activeSheet || activeNameSplit) return
    cancelSuggestions()
    protectedSources.current = new Set([...protectedSources.current].flatMap(index => index === sourceIndex ? [] : [index > sourceIndex ? index + 1 : index]))
    try {
      const result = materializeBulkImportNameSplit(activeSheet, sourceIndex, strategy)
      setSheets(current => current.map((sheet, index) => index === activeSheetIndex ? result.sheet : sheet))
      setSheetNameSplits(current => ({ ...current, [activeSheetIndex]: toSheetNameSplit(result, activeSheet) }))
      setMappings(current => shiftMappingsForSplit(current, sourceIndex))
      setSelectedSource(null)
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The selected column could not be split.')
    }
  }

  const changePreviewSplitStrategy = (strategy: BulkImportNameSplitStrategy) => {
    if (!activeNameSplit) return
    cancelSuggestions()
    try {
      const result = materializeBulkImportNameSplit(activeNameSplit.originalSheet, activeNameSplit.sourceColumnIndex, strategy)
      setSheets(current => current.map((sheet, index) => index === activeSheetIndex ? result.sheet : sheet))
      setSheetNameSplits(current => ({ ...current, [activeSheetIndex]: toSheetNameSplit(result, activeNameSplit.originalSheet) }))
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The split rule could not be changed.')
    }
  }

  const undoPreviewSplit = () => {
    if (!activeNameSplit) return
    cancelSuggestions()
    protectedSources.current = new Set([...protectedSources.current].flatMap(index => index === activeNameSplit.sourceColumnIndex || index === activeNameSplit.sourceColumnIndex + 1 ? [] : [index > activeNameSplit.sourceColumnIndex + 1 ? index - 1 : index]))
    setSheets(current => current.map((sheet, index) => index === activeSheetIndex ? activeNameSplit.originalSheet : sheet))
    setMappings(current => restoreMappingsAfterSplit(current, activeNameSplit.sourceColumnIndex))
    setSheetNameSplits(current => Object.fromEntries(Object.entries(current).filter(([index]) => Number(index) !== activeSheetIndex)))
    setSelectedSource(null)
    setError('')
  }

  const onSourceKey = (event: KeyboardEvent<HTMLDivElement>, sourceIndex: number) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedSource(current => current === sourceIndex ? null : sourceIndex) }
  }
  const onTargetKey = (event: KeyboardEvent<HTMLDivElement>, targetCode: string) => {
    if ((event.key === 'Enter' || event.key === ' ') && selectedSource !== null) { event.preventDefault(); mapColumn(selectedSource, targetCode) }
  }
  const onTargetDrop = (event: DragEvent<HTMLDivElement>, targetCode: string) => {
    event.preventDefault()
    const rawSourceIndex = event.dataTransfer.getData('application/x-smart-bulk-source')
    const sourceIndex = Number(rawSourceIndex)
    if (rawSourceIndex !== '' && Number.isInteger(sourceIndex)) mapColumn(sourceIndex, targetCode)
  }

  const prepare = async () => {
    if (!sourceFile || !activeSheet || mappedReviewProblem) return
    setBusy(true); setError('')
    try { await p.onPrepared(prepareMappedBulkImport(sourceFile, activeSheet, definition, mappings, {
      operation,
      employeeSalaryContext: salaryTemplate ? { templateId: String(salaryTemplate.id) } : undefined,
      employeeCodeGeneration: { enabled: !p.resolveEmployeeCodesOnReview && generateEmployeeCodes, prefix: p.clientCode ?? '', digits: employeeCodeDigits, existingCodes: p.existingEmployeeCodes ?? [] },
      preTransformedRows: activeNameSplit?.splitRows,
      sourceColumnTransforms: activeNameSplit ? {
        [activeNameSplit.firstNameColumnIndex]: `Split from: ${activeNameSplit.sourceHeader} / First Name`,
        [activeNameSplit.lastNameColumnIndex]: `Split from: ${activeNameSplit.sourceHeader} / Last Name`
      } : undefined
    })) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Mapped spreadsheet could not be prepared.') }
    finally { setBusy(false) }
  }

  const reviewTemplate = async () => {
    if (!templateFile || !p.onTemplateFile || templateReviewProblem) return
    setBusy(true); setError('')
    try { await p.onTemplateFile(templateFile, operation, salaryTemplate ? { templateId: String(salaryTemplate.id) } : undefined) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Template could not be prepared.') }
    finally { setBusy(false) }
  }
  const downloadPayrollTemplate = async (selectedColumnIds: string[]) => {
    if (busy || p.salaryLoading || !salaryTemplate || !p.onDownloadPayrollTemplate) return
    setBusy(true); setError('')
    try { await p.onDownloadPayrollTemplate(operation, String(salaryTemplate.id), selectedColumnIds) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Payroll template could not be downloaded.') }
    finally { setBusy(false) }
  }
  const reviewPayrollTemplate = async () => {
    if (payrollReviewProblem || !payrollFile || !salaryTemplate || !p.onPayrollTemplateFile) return
    setBusy(true); setError('')
    try { await p.onPayrollTemplateFile(payrollFile, operation, { templateId: String(salaryTemplate.id) }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Payroll template could not be prepared.') }
    finally { setBusy(false) }
  }
  const cancel = () => { cancelSuggestions(); setSourcePreviewOpen(false); p.onCancel() }

  const footer = <div className="smart-bulk-footer">
    <div><b>{mode === 'mapped' ? `${Object.keys(mappings).length} fields mapped` : (mode === 'payroll' ? payrollFile : templateFile)?.name || 'No template selected'}</b><span id={reviewStatusId} role="status">{reviewProblem || (mode === 'mapped' && activeSheet ? `${activeSheet.rows.length} data rows loaded. Review validates these rows before the final import confirmation.` : 'Nothing is imported until the final preview is confirmed.')}</span></div>
    <Space wrap>
      <Button disabled={busy} onClick={cancel}>Cancel</Button>
      {mode === 'mapped'
        ? <Button data-testid="smart-bulk-continue" type="primary" loading={busy} disabled={Boolean(mappedReviewProblem)} aria-describedby={reviewStatusId} onClick={() => void prepare()}>Review mapped data</Button>
        : mode === 'payroll' ? <Button data-testid="smart-bulk-payroll-continue" type="primary" loading={busy} disabled={Boolean(payrollReviewProblem)} aria-describedby={reviewStatusId} onClick={() => void reviewPayrollTemplate()}>Review payroll {operation === 'update' ? 'update' : 'upload'}</Button>
          : <Button data-testid="smart-bulk-template-continue" type="primary" loading={busy} disabled={Boolean(templateReviewProblem)} aria-describedby={reviewStatusId} onClick={() => void reviewTemplate()}>Review template</Button>}
    </Space>
  </div>

  return <Drawer
    className="smart-bulk-drawer"
    width="min(1440px,98vw)"
    placement="right"
    open={p.open}
    title={<div className="smart-bulk-title"><span>SMART BULK UPLOAD</span><b>{definition.moduleLabel}</b><small>Import a standard template or map columns from any Excel/CSV file.</small></div>}
    onClose={cancel}
    maskClosable={!busy}
    closable={!busy}
    footer={footer}
  >
    <div className="smart-bulk-shell" data-testid="smart-bulk-drawer">
      <section className="smart-bulk-operation" data-testid="smart-bulk-operation">
        <div><b>{p.resolveEmployeeCodesOnReview ? 'Compare client employee list' : 'What should this import do?'}</b><span>{p.resolveEmployeeCodesOnReview ? 'Review existing, new and missing employees before saving any changes.' : 'Choose explicitly so blank cells never erase existing employee data.'}</span></div>
        <Select value={operation} disabled={busy || p.resolveEmployeeCodesOnReview} onChange={value => { if (!p.resolveEmployeeCodesOnReview) { cancelSuggestions(); setOperation(value) } }} options={[
          { value: 'insert', label: 'Add new employees only' },
          { value: 'update', label: 'Update existing employees only' },
          { value: 'upsert', label: 'Add new + update existing' }
        ]} />
      </section>
      {operation === 'update' && <Alert type="info" showIcon message="Bulk update existing employees" description="Map the existing Employee Code from your spreadsheet or use the HRMS update workbook. Employee ID is optional. Blank cells keep current values. Grades must exist in the Employee Grade master. Valid categories are Highly skilled, Skilled, Semi-skilled and Unskilled." />}
      <div className={`smart-bulk-mode-tabs${p.onPayrollTemplateFile ? ' has-payroll' : ''}`} role="tablist" aria-label="Bulk upload method">
        <button type="button" role="tab" disabled={busy} aria-selected={mode === 'mapped'} className={mode === 'mapped' ? 'active' : ''} onClick={() => { cancelSuggestions(); setMode('mapped') }}><LinkOutlined /><span><b>Map any spreadsheet</b><small>Upload different column names and connect them to HRMS fields.</small></span><em>Recommended</em></button>
        <button type="button" role="tab" disabled={busy} aria-selected={mode === 'template'} className={mode === 'template' ? 'active' : ''} onClick={() => { cancelSuggestions(); setMode('template') }}><CloudUploadOutlined /><span><b>Use HRMS template</b><small>Upload the standard employee template without manual mapping.</small></span></button>
        {p.onPayrollTemplateFile && <button type="button" role="tab" aria-selected={mode === 'payroll'} disabled={busy} data-testid="smart-bulk-payroll-tab" className={mode === 'payroll' ? 'active' : ''} onClick={() => { cancelSuggestions(); setMode('payroll') }}><CloudUploadOutlined /><span><b>Payroll-related data</b><small>Simple employee details and salary inputs.</small></span></button>}
      </div>

      {error && <Alert type="error" showIcon closable message="Spreadsheet needs attention" description={error} onClose={() => setError('')} />}
      {salarySetupPending && <Alert type="info" showIcon message="Loading this client’s salary templates…" />}
      {missingSalarySetup && <Alert type="warning" showIcon message="Kindly add salary template first" description="Create a saved salary template for this client before adding employees in bulk." action={p.onCreateSalaryTemplate ? <Button data-testid="smart-bulk-create-salary-template" disabled={busy} onClick={p.onCreateSalaryTemplate}>Add salary template</Button> : undefined} />}
      {!missingSalarySetup && salaryMappingControls}
      {onboarding && !p.salaryLoading && availableSalaryTemplates.length > 0 && !salaryTemplate && <Alert type="info" showIcon message="Choose the salary template for these employees before uploading." />}
      {mode === 'payroll' ? <section className="smart-bulk-template-panel" data-testid="smart-bulk-payroll-panel">
        <div><h3>Payroll-related data · {operation === 'update' ? 'Update' : 'Upload'}</h3>
          <p>{operation === 'update' ? 'Download existing employees and their saved amounts. Blank cells keep existing values; 0 sets an amount to zero.' : operation === 'upsert' ? 'Fill employee codes and salary amounts. Existing codes update; new codes add employees.' : 'Download a blank template and fill new employees with their salary amounts.'}</p>
          <p>Employee Code, Emp Name, Email, Mobile, Location and Monthly CTC are included. Choose the salary inputs to add.</p>
          {p.clientId && salaryTemplate && !p.salaryLoading && p.onDownloadPayrollTemplate && <PayrollSalaryColumnPicker
            key={`${p.clientId}:${salaryTemplate.id}`} clientId={p.clientId} templateId={String(salaryTemplate.id)} operation={operation}
            busy={busy} testId="smart-bulk-payroll-download" downloadLabel={`Download payroll ${operation === 'update' ? 'update' : 'upload'} template`}
            onDownload={ids => void downloadPayrollTemplate(ids)} />}
        </div>
        <FileDropZone testId="smart-bulk-payroll-file-input" title={payrollFile ? payrollFile.name : 'Upload completed payroll-related data'} detail={payrollFile ? formatBytes(payrollFile.size) : 'Plain Excel or CSV. Matching headings are read automatically.'} busy={busy || p.salaryLoading || !salaryTemplate} onFile={setPayrollFile} />
      </section> : mode === 'template' ? <TemplateUploadPanel file={templateFile} busy={busy || salaryIntakeBlocked} operation={operation} definition={definition} selectedFields={templateFields} onSelectedFields={chooseTemplateFields} onFile={file => { if (!salaryIntakeBlocked && !busy) setTemplateFile(file) }} onDownload={p.onDownloadTemplate ? (operation, fields) => { if (!salaryIntakeBlocked && !busy) p.onDownloadTemplate?.(operation, fields, salaryTemplate ? String(salaryTemplate.id) : undefined) } : undefined} /> : <>
        <SourceUploadPanel file={sourceFile} busy={busy || salaryIntakeBlocked} onFile={file => void loadSourceFile(file)} onPreview={activeSheet ? () => setSourcePreviewOpen(true) : undefined} />
        {activeSheet && <>
          <section className="smart-bulk-summary" aria-label="Mapping summary">
            <div><span>Worksheet</span><Select aria-label="Worksheet" value={activeSheetIndex} onChange={changeSheet} options={sheets.map((sheet, index) => ({ value: index, label: `${sheet.name} (${sheet.rows.length} rows)` }))} /></div>
            <div>{headerRowSelector('smart-bulk-header-row')}</div>
            <div><span>Detected columns</span><b>{sourceColumns.length}</b></div>
            <div><span>Mapped fields</span><b className="success">{Object.keys(mappings).length}</b></div>
            <div data-testid="smart-bulk-unmapped-count"><span>Skipped columns</span><b>{Math.max(0, sourceColumns.length - mappedSourceColumns.size)}</b></div>
            <div><span>Required missing</span><b className={missingRequired.length ? 'danger' : 'success'}>{missingRequired.length}</b></div>
          </section>

          {p.resolveEmployeeCodesOnReview ? <Alert type="info" showIcon message="Blank employee codes are checked during client list comparison. Existing identities keep their HRMS code; only proven new employees receive a new code." /> : <EmployeeCodeGeneration enabled={generateEmployeeCodes} digits={employeeCodeDigits} clientCode={p.clientCode ?? ''} nextCode={nextEmployeeCodePreview(p.clientCode ?? '', employeeCodeDigits, p.existingEmployeeCodes ?? [])} generationDisabled={operation === 'update'} onEnabled={setGenerateEmployeeCodes} onDigits={setEmployeeCodeDigits}>
            {operation === 'update' && <small>Code generation is intentionally disabled in Update mode.</small>}
            {operation !== 'update' && generateEmployeeCodes && <small>Blank codes are checked against this client’s employees first. Possible existing matches stay open for review.</small>}
          </EmployeeCodeGeneration>}

          <section className="smart-bulk-bucket" data-testid="smart-bulk-mapping-bucket">
            <header><div><b>Mapped pairs</b><span>Matching colours show which uploaded column feeds each HRMS field.</span></div>{suggestionControls}</header>
            <div>{Object.entries(mappings).length ? Object.entries(mappings).map(([code, sourceIndex]) => {
              const field = fieldByCode(code)
              if (!field) return null
              const color = bulkImportMappingColor(definition.fields.indexOf(field))
              return <span className="smart-bulk-pair" data-testid="smart-bulk-mapping-row" data-field-code={field.code} key={code} style={{ '--map-color': color } as CSSProperties}><i />{sourceColumns[sourceIndex]?.header || `Column ${sourceIndex + 1}`}<strong>{'->'}</strong>{field.label}{suggestedTargets.has(code) && <em>Suggested</em>}<button type="button" aria-label={`Remove ${field.label} mapping`} onClick={() => unmapTarget(code)}>x</button></span>
            }) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No fields mapped yet" />}</div>
          </section>
          {suggestionStatus}

          {missingRequired.length > 0 && <Alert type="warning" showIcon message="Map required fields before continuing" description={missingRequired.map(field => field.code === 'EmployeeCode' && chooseEmployeeCodeSource ? 'Employee Code · Select the column that identifies this client’s employees.' : field.label).join(', ')} />}

          <section className="smart-bulk-mapper" data-testid="smart-bulk-mapper">
            <header><div><b>Column mapping workspace</b><span>Drag a source column onto a target, or click a source and then its target.</span></div><Tag color={selectedSource === null ? 'default' : 'purple'}>{selectedSource === null ? 'Select a source column' : `${sourceColumns[selectedSource]?.header} selected`}</Tag></header>
            <div className="smart-bulk-map-scroll">
              <div className="smart-bulk-map-canvas" ref={canvasRef}>
                <svg className="smart-bulk-connectors" aria-hidden="true">{connectors.map(connector => <path data-testid="smart-bulk-connector" key={connector.code} d={connector.path} stroke={connector.color} />)}</svg>
                <div className="smart-bulk-column smart-bulk-source-list" data-testid="smart-bulk-source-list">
                  <div className="smart-bulk-column-head"><div><b>Uploaded columns</b><span>{sourceColumns.length} detected</span></div><Input allowClear value={sourceSearch} onChange={event => setSourceSearch(event.target.value)} placeholder="Find source column..." /></div>
                  {visibleSources.map(column => {
                    const target = targetForSource(column.index)
                    const targetIndex = target ? definition.fields.indexOf(target) : -1
                    const color = target ? bulkImportMappingColor(targetIndex) : '#94a3b8'
                    return <div
                      ref={node => { if (node) sourceRefs.current.set(column.index, node); else sourceRefs.current.delete(column.index) }}
                      key={`${column.index}-${column.header}`}
                      className={`smart-bulk-source-card${selectedSource === column.index ? ' selected' : ''}${target ? ' mapped' : ''}`}
                      style={{ '--map-color': color } as CSSProperties}
                      draggable
                      role="button"
                      tabIndex={0}
                      data-testid="smart-bulk-source-column"
                      data-source-column={column.header}
                      data-mapped={Boolean(target)}
                      onClick={() => setSelectedSource(current => current === column.index ? null : column.index)}
                      onKeyDown={event => onSourceKey(event, column.index)}
                      onDragStart={event => { event.dataTransfer.effectAllowed = 'link'; event.dataTransfer.setData('application/x-smart-bulk-source', String(column.index)); setSelectedSource(column.index) }}
                    ><i /><div><b>{column.header}</b><span>{column.samples.length ? column.samples.join(' / ') : 'No sample values'}</span></div><em>{target ? target.label : 'Skipped if unmapped'}</em></div>
                  })}
                </div>

                <div className="smart-bulk-arrow-guide"><LinkOutlined /><span>Drag or click</span></div>

                <div className="smart-bulk-column smart-bulk-target-list" data-testid="smart-bulk-target-list">
                  <div className="smart-bulk-column-head"><div><b>HRMS target fields</b><span>{definition.fields.length} available</span></div><Input allowClear value={targetSearch} onChange={event => setTargetSearch(event.target.value)} placeholder="Find HRMS field..." /></div>
                  {groups.map(group => <section className="smart-bulk-target-group" key={group}><h4>{group}</h4>{visibleTargets.filter(field => field.group === group).map(field => {
                    const sourceIndex = mappings[field.code]
                    const mapped = sourceIndex !== undefined
                    const color = bulkImportMappingColor(definition.fields.indexOf(field))
                    return <div
                      ref={node => { if (node) targetRefs.current.set(field.code, node); else targetRefs.current.delete(field.code) }}
                      key={field.code}
                      className={`smart-bulk-target-card${mapped ? ' mapped' : ''}${selectedSource !== null ? ' ready' : ''}`}
                      style={{ '--map-color': color } as CSSProperties}
                      role="button"
                      tabIndex={0}
                      data-testid="smart-bulk-target-field"
                      data-field-code={field.code}
                      data-mapped={mapped}
                      onClick={() => { if (selectedSource !== null) mapColumn(selectedSource, field.code) }}
                      onKeyDown={event => onTargetKey(event, field.code)}
                      onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'link' }}
                      onDrop={event => onTargetDrop(event, field.code)}
                    ><i /><div><b>{field.label}{field.required && <sup>Required</sup>}</b><span>{mapped ? `From: ${sourceColumns[sourceIndex]?.header}` : field.description || `${field.type} field${field.defaultValue !== undefined ? ` / Default ${field.defaultValue}` : ''}`}</span></div>{mapped && <button type="button" aria-label={`Remove ${field.label} mapping`} onClick={event => { event.stopPropagation(); unmapTarget(field.code) }}><DeleteOutlined /></button>}</div>
                  })}</section>)}
                </div>
              </div>
            </div>
          </section>
        </>}
      </>}
      {sourceFile && activeSheet && <SmartBulkSourcePreview key={`${activeSheetIndex}-${activeSheet.headerRow}`} headerRowSelector={headerRowSelector('smart-bulk-preview-header-row')} salaryControls={salaryMappingControls} suggestionControls={suggestionControls} suggestionNotice={suggestionStatus} suggestedTargets={suggestedTargets} open={p.open && sourcePreviewOpen} fileName={sourceFile.name} sheet={activeSheet} definition={definition} mappings={mappings} split={activeNameSplit} onMap={mapColumn} onUnmapSource={unmapSource} onSplitColumn={splitPreviewColumn} onSplitStrategyChange={changePreviewSplitStrategy} onUndoSplit={undoPreviewSplit} onClose={() => setSourcePreviewOpen(false)} />}
    </div>
  </Drawer>
}

function SourceUploadPanel(p: { file: File | null; busy: boolean; onFile: (file: File) => void; onPreview?: () => void }) {
  return <div className="smart-bulk-source-upload-row"><FileDropZone testId="smart-bulk-file-input" title={p.file ? p.file.name : 'Drop any Excel or CSV file here'} detail={p.file ? `${formatBytes(p.file.size)} / Columns will be detected from the selected worksheet.` : 'Different column names are supported. Your original file is never changed.'} busy={p.busy} onFile={p.onFile} />{p.file && p.onPreview && <Button data-testid="smart-bulk-source-preview-open" className="smart-bulk-source-preview-open" onClick={p.onPreview}>Preview, split & map</Button>}</div>
}

function TemplateUploadPanel(p: { file: File | null; busy: boolean; operation: BulkImportOperation; definition: BulkImportDefinition; selectedFields: string[]; onSelectedFields: (fields: string[]) => void; onFile: (file: File) => void; onDownload?: (operation?: BulkImportOperation, selectedFieldCodes?: string[]) => void }) {
  const requiredCodes = p.definition.fields.filter(field => field.required && !(field.requiredForNew && p.operation === 'update')).map(field => field.code)
  const effectiveFields = Array.from(new Set([...requiredCodes, ...p.selectedFields]))
  return <section className="smart-bulk-template-panel">
    <div><span>SELECTIVE TEMPLATE</span><h3>Download only the fields you need</h3><p>{p.operation === 'update' ? 'The update workbook includes Employee ID and current values. Unselected and blank fields remain unchanged.' : 'Required identity fields are included automatically. Pick any additional columns for new employees.'}</p>
      <Select aria-label="Employee template fields" mode="multiple" allowClear showSearch optionFilterProp="label" value={p.selectedFields} onChange={p.onSelectedFields} maxTagCount="responsive" placeholder="Select employee fields" options={p.definition.fields.map(field => ({ value: field.code, label: `${field.group} / ${field.label}`, disabled: requiredCodes.includes(field.code) }))} />
      {p.onDownload && <Button data-testid="smart-bulk-selective-template-download" icon={<DownloadOutlined />} disabled={p.busy || !effectiveFields.length} onClick={() => { if (!p.busy) p.onDownload?.(p.operation, effectiveFields) }}>Download selected template</Button>}
    </div>
    <FileDropZone testId="smart-bulk-template-file-input" title={p.file ? p.file.name : 'Drop completed HRMS template here'} detail={p.file ? formatBytes(p.file.size) : 'Excel (.xlsx) and CSV files are accepted.'} busy={p.busy} onFile={p.onFile} />
  </section>
}

function FileDropZone(p: { testId: string; title: string; detail: string; busy: boolean; onFile: (file: File) => void }) {
  const take = (files: FileList | null) => { const file = files?.[0]; if (file && !p.busy) p.onFile(file) }
  return <label className={`smart-bulk-drop-zone${p.busy ? ' busy' : ''}`} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); take(event.dataTransfer.files) }}>
    <input data-testid={p.testId} type="file" disabled={p.busy} accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => { take(event.target.files); event.currentTarget.value = '' }} />
    <CloudUploadOutlined /><div><b>{p.title}</b><span>{p.detail}</span></div><em>Choose file</em>
  </label>
}

function uniqueSamples(rows: string[][], index: number) {
  return Array.from(new Set(rows.map(row => (row[index] ?? '').trim()).filter(Boolean))).slice(0, 3)
}

function matchesSearch(values: string[], search: string) {
  const needle = normalizeBulkImportHeader(search)
  return !needle || values.some(value => normalizeBulkImportHeader(value).includes(needle))
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function shiftMappingsForSplit(current: BulkImportMapping, sourceIndex: number): BulkImportMapping {
  return Object.fromEntries(Object.entries(current).flatMap(([code, index]) => index === sourceIndex ? [] : [[code, index > sourceIndex ? index + 1 : index]]))
}

function restoreMappingsAfterSplit(current: BulkImportMapping, sourceIndex: number): BulkImportMapping {
  return Object.fromEntries(Object.entries(current).flatMap(([code, index]) => index === sourceIndex || index === sourceIndex + 1 ? [] : [[code, index > sourceIndex + 1 ? index - 1 : index]]))
}

function toSheetNameSplit(result: MaterializedBulkImportNameSplit, originalSheet: ImportPreviewSheet): SheetNameSplit {
  const { sheet: _sheet, ...split } = result
  return { ...split, originalSheet }
}
