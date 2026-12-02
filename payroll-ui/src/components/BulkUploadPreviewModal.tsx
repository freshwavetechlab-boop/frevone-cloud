import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Alert, Button, Drawer, Pagination, Space, Tag } from 'antd'
import { hasCellIssue, type ImportPreviewData, type ImportPreviewIssue } from '../utils/importPreview'
import { normalizeEmployeeSalaryAmount, resolveEmployeeCtc } from '../utils/employeeCtc'
import { salaryInputPreviewChanged, type SalaryInputPreviewComparison } from '../utils/employeeSalaryImportReview'

export type BulkUploadPreviewSheet = {
  name: string
  headers: string[]
  rows: string[][]
  issues?: ImportPreviewIssue[]
}

export type BulkUploadPreviewState = {
  open: boolean
  title: string
  fileName: string
  headers: string[]
  rows: string[][]
  issues: ImportPreviewIssue[]
  sheets?: BulkUploadPreviewSheet[]
  columnMeta?: Record<string, BulkUploadPreviewColumnMeta>
  salaryComparisons?: SalaryInputPreviewComparison[]
  unchangedSalaryRows?: number
}

export type BulkUploadPreviewColumnMeta = { sourceHeader: string; color: string; kind: 'mapped' | 'default' | 'generated' | 'transformed' }

export const emptyBulkUploadPreview: BulkUploadPreviewState = { open: false, title: '', fileName: '', headers: [], rows: [], issues: [] }

type SheetValidator = (data: ImportPreviewData) => ImportPreviewIssue[]

export default function BulkUploadPreviewModal(p: { preview: BulkUploadPreviewState; importing?: boolean; importError?: string; syncEmployeeCtc?: boolean; reviewEmployeeDuplicates?: boolean; confirmText?: string; readyMessage?: string; onCancel: () => void; onConfirm: (preview: BulkUploadPreviewState) => void; onResolveDuplicates?: (mode: 'skip' | 'replace' | 'replaceAll', sheetName: string, draft: BulkUploadPreviewState) => void; renderSheetTools?: (sheet: BulkUploadPreviewSheet, applyRows: (rows: string[][], validate?: SheetValidator) => void, sheets: BulkUploadPreviewSheet[]) => ReactNode; renderCellExtra?: (sheet: BulkUploadPreviewSheet, rowIndex: number, colIndex: number, change: (value: string) => void, sheets: BulkUploadPreviewSheet[]) => ReactNode; uniqueFields?: string[][]; validateSheet?: SheetValidator }) {
  const [activeSheet, setActiveSheet] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(100)
  const [draft, setDraft] = useState<BulkUploadPreviewState>(p.preview)
  const sheets = useMemo(() => draft.sheets?.length ? draft.sheets : [{ name: 'Preview', headers: draft.headers, rows: draft.rows, issues: draft.issues }], [draft])
  const current = sheets[Math.min(activeSheet, sheets.length - 1)] ?? sheets[0]
  const currentIssues = current?.issues ?? draft.issues
  const totalRows = draft.sheets?.length ? draft.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0) : draft.rows.length
  const allVisibleRows = current?.rows ?? []
  const lastPage = Math.max(1, Math.ceil(allVisibleRows.length / pageSize))
  const currentPage = Math.min(page, lastPage)
  const pageStart = (currentPage - 1) * pageSize
  const visibleRows = allVisibleRows.slice(pageStart, pageStart + pageSize)
  const comparisonKey = (sheet: string, id: string, code: string) => JSON.stringify([sheet, id, code])
  const salaryComparisons = useMemo(() => new Map(draft.salaryComparisons?.map(comparison =>
    [comparisonKey(comparison.sheet, comparison.employeeId, comparison.employeeCode), comparison])), [draft.salaryComparisons])
  const salaryComparison = (sheet: BulkUploadPreviewSheet, row: string[]) => salaryComparisons.get(comparisonKey(sheet.name,
    row[sheet.headers.indexOf('Employee ID')], row[sheet.headers.indexOf('Employee Code')]))
  const salaryRows = draft.salaryComparisons ? sheets.flatMap(sheet => sheet.rows.map(row => {
    const comparison = salaryComparison(sheet, row)
    return { comparison, changed: comparison ? salaryInputPreviewChanged(comparison, sheet.headers, row) : true,
      samePeriod: comparison?.effectiveFrom === row[sheet.headers.indexOf('Salary Effective From')]?.trim() }
  })) : undefined
  const changedRows = salaryRows?.filter(row => row.changed).length || 0
  const recurringSalary = Boolean(current?.headers.includes('Salary Apply Mode'))
  const currentPayRows = salaryRows?.filter(row => row.changed && row.samePeriod && row.comparison?.changesCurrentPay === true).length || 0
  const otherPeriodRows = salaryRows?.filter(row => row.samePeriod && row.comparison?.changesCurrentPay === false).length || 0
  const importLabel = recurringSalary && salaryRows ? 'Update Basic Pay' : otherPeriodRows > 0 ? 'Import for selected dates' : currentPayRows > 0 ? 'Update current Basic Pay' : 'Import'
  const reviewRows = salaryRows?.filter(row => !row.comparison || row.comparison.needsReview).length || 0
  const hasErrors = draft.issues.length > 0
  const hasDuplicateIssues = draft.issues.some(issue => issue.message.toLowerCase().includes('duplicates row'))
  const reviewableDuplicates = Boolean(p.reviewEmployeeDuplicates && hasErrors && draft.issues.every(issue =>
    issue.column?.replace(/[\s_-]/g, '').toLowerCase() === 'employeecode' && issue.message.toLowerCase().includes('duplicates row')))
  useEffect(() => {
    setDraft(p.preview)
    if (p.preview.open) { setActiveSheet(0); setPage(1) }
  }, [p.preview])
  const applyDraft = (next: BulkUploadPreviewState) => setDraft(rebuildIssues(next, p.uniqueFields ?? [], p.validateSheet, activeSheet))
  const replaceSheetRows = (rows: string[][], validate?: SheetValidator) => {
    const nextSheets = sheets.map((sheet, index) => index === activeSheet ? { ...sheet, rows } : sheet)
    setDraft(rebuildIssues({ ...draft, sheets: nextSheets, rows: nextSheets.flatMap(sheet => sheet.rows) }, p.uniqueFields ?? [], validate ?? p.validateSheet, validate ? -1 : activeSheet))
  }
  const updateCell = (rowIndex: number, colIndex: number, value: string) => {
    const editRow = (row: string[]) => {
      const next = [...row]
      next[colIndex] = value
      const headers = current.headers
      const annualIndex = headers.indexOf('Annual CTC'), monthlyIndex = headers.indexOf('Monthly CTC')
      if (p.syncEmployeeCtc && annualIndex >= 0 && monthlyIndex >= 0 && (colIndex === annualIndex || colIndex === monthlyIndex)) {
        const ctc = colIndex === annualIndex ? resolveEmployeeCtc(value, '') : resolveEmployeeCtc('', value)
        next[annualIndex] = ctc.annual
        next[monthlyIndex] = ctc.monthly
      }
      return next
    }
    if (draft.sheets?.length) {
      const nextSheets = draft.sheets.map((sheet, index) => index === activeSheet ? { ...sheet, rows: sheet.rows.map((row, r) => r === rowIndex ? editRow(row) : row) } : sheet)
      applyDraft({ ...draft, rows: nextSheets.flatMap(sheet => sheet.rows), sheets: nextSheets })
      return
    }
    const rows = draft.rows.map((row, r) => r === rowIndex ? editRow(row) : row)
    applyDraft({ ...draft, rows })
  }
  const deleteRow = (rowIndex: number) => {
    if (draft.sheets?.length) {
      const nextSheets = draft.sheets.map((sheet, index) => index === activeSheet ? { ...sheet, rows: sheet.rows.filter((_, r) => r !== rowIndex) } : sheet)
      applyDraft({ ...draft, rows: nextSheets.flatMap(sheet => sheet.rows), sheets: nextSheets })
      return
    }
    applyDraft({ ...draft, rows: draft.rows.filter((_, r) => r !== rowIndex) })
  }
  return <Drawer className="bulk-preview-modal" width="min(1280px,96vw)" placement="right" open={draft.open} title={draft.title} onClose={p.onCancel} maskClosable={!p.importing} closable={!p.importing} footer={<Space><Button disabled={p.importing} onClick={p.onCancel}>Cancel</Button><Button data-testid="bulk-preview-import" type="primary" loading={p.importing} disabled={hasErrors && !reviewableDuplicates || !draft.rows.length} onClick={() => p.onConfirm(draft)}>{reviewableDuplicates ? 'Review duplicate rows' : p.confirmText || importLabel}</Button></Space>}>
    <div className="bulk-preview-content" data-testid="smart-bulk-preview">
      <Space wrap>
        <Tag>{draft.fileName || 'Selected file'}</Tag>
        <Tag color="blue">{totalRows} rows</Tag>
        <Tag color={hasErrors ? 'red' : 'green'}>{hasErrors ? `${draft.issues.length} issue(s)` : 'Ready to import'}</Tag>
        {salaryRows && <><Tag color="gold" data-testid="bulk-preview-changed-count">{changedRows} changed rows</Tag><Tag>{salaryRows.length - changedRows + (draft.unchangedSalaryRows ?? 0)} unchanged rows</Tag>{reviewRows > 0 && <Tag color="orange">{reviewRows} need identity review</Tag>}</>}
      </Space>
      {otherPeriodRows > 0 && <Alert type="warning" showIcon message={`${otherPeriodRows} ${otherPeriodRows === 1 ? 'row applies' : 'rows apply'} to a different salary period`}
        description="These amounts apply only to the date ranges shown." />}
      {current && p.renderSheetTools?.(current, replaceSheetRows, sheets)}
      {hasErrors && <Alert type={reviewableDuplicates ? 'warning' : 'error'} showIcon message={reviewableDuplicates ? 'Repeated employee codes need row selection.' : 'Review highlighted cells before import.'} description={<>{reviewableDuplicates && <p>Continue to identity review to compare the employee and row numbers, then choose which row to keep. All rows remain in this preview.</p>}{draft.issues.slice(0, 8).map(issue => <div key={`${issue.rowNumber}-${issue.column}-${issue.message}`}>Row {issue.rowNumber}{issue.column ? `, ${issue.column}` : ''}: {issue.message}</div>)}</>} />}
      {p.importError && <Alert type="error" showIcon message="Import was not started" description={`${p.importError} Your preview is still here. Correct the issue or click Import to retry.`} />}
      {!hasErrors && !p.importError && <Alert type="info" showIcon message={p.importing ? 'Checking employee matches before starting the background import…' : p.readyMessage || 'Preview looks okay. Click Import to start upload.'} />}
      {hasDuplicateIssues && p.onResolveDuplicates && !p.reviewEmployeeDuplicates && <div className="bulk-preview-resolve">
        <span>Repeated employee codes found. Choose which row supplies the Employee Master values.</span>
        <Space wrap size={8}>
          <Button size="small" onClick={() => p.onResolveDuplicates?.('skip', current?.name ?? '', draft)}>Keep first per code</Button>
          <Button size="small" onClick={() => p.onResolveDuplicates?.('replace', current?.name ?? '', draft)}>Keep last per code</Button>
          <Button size="small" type="primary" onClick={() => p.onResolveDuplicates?.('replaceAll', current?.name ?? '', draft)}>Keep last in all sheets</Button>
        </Space>
      </div>}
      <div className="bulk-preview-grid-shell" inert={p.importing}>
        <div className="bulk-preview-table">
          <table>
            <thead><tr><th>#</th><th>Action</th>{(current?.headers ?? []).map(header => {
              if (header === 'Salary Apply Mode') return null
              const meta = draft.columnMeta?.[header]
              const label = p.syncEmployeeCtc ? header.replace(/ · (?:Monthly amount|Daily rate|Calculated) \[SALARY_(?:INPUT|CALC):\d+\]$/i, '') : header
              const source = label !== header && meta?.sourceHeader === header ? undefined : meta?.sourceHeader
              return <th key={header} className={meta ? 'mapped-preview-column' : ''} style={meta ? { '--preview-map-color': meta.color } as CSSProperties : undefined}><div className="bulk-preview-column-head"><span title={label === header ? undefined : header}>{label}</span>{source && <small>{meta?.kind === 'mapped' ? `From: ${source}` : source}</small>}</div></th>
            })}</tr></thead>
            <tbody>{visibleRows.map((row, visibleRowIndex) => {
              const rowIndex = pageStart + visibleRowIndex
              const rowNumber = rowIndex + 2
              const rowIssue = currentIssues.some(issue => issue.rowNumber === rowNumber)
              const comparison = salaryComparison(current, row)
              const changed = !!draft.salaryComparisons && (!comparison || salaryInputPreviewChanged(comparison, current.headers, row))
              return <tr key={rowIndex} className={`${rowIssue ? 'has-error' : ''}${changed ? ' has-changes' : ''}`} data-salary-changed={changed || undefined}><td>{rowNumber}</td><td><button type="button" className="bulk-preview-row-delete" onClick={() => deleteRow(rowIndex)}>Skip</button></td>{(current?.headers ?? []).map((header, colIndex) => {
                if (header === 'Salary Apply Mode') return null
                const meta = draft.columnMeta?.[header]
                const issue = hasCellIssue(currentIssues, rowNumber, header)
                return <td key={header} className={`${issue ? 'cell-error' : ''}${meta ? ' mapped-preview-column' : ''}`} style={meta ? { '--preview-map-color': meta.color } as CSSProperties : undefined}><input value={row[colIndex] || ''} onChange={event => updateCell(rowIndex, colIndex, event.target.value)} onBlur={event => {
                  if (p.syncEmployeeCtc && /\[SALARY_INPUT:\d+\]$/i.test(header)) {
                    const value = normalizeEmployeeSalaryAmount(event.target.value)
                    if (value !== event.target.value) updateCell(rowIndex, colIndex, value)
                  }
                }} aria-label={`${header} row ${rowNumber}`} />{header === 'Salary Effective From' && comparison?.effectiveFrom && <small className="bulk-preview-salary-period">{row[colIndex]?.trim() === comparison.effectiveFrom ? <>{comparison.effectiveFrom} → {comparison.effectiveTo || 'onward'}{comparison.changesCurrentPay === false ? ' · Does not change current Basic Pay' : ''}</> : 'Date changed · period will be checked before import'}</small>}{p.renderCellExtra?.(current, rowIndex, colIndex, value => updateCell(rowIndex, colIndex, value), sheets)}</td>
              })}</tr>
            })}</tbody>
          </table>
        </div>
        <div className="bulk-preview-pagination"><span>Showing {allVisibleRows.length ? pageStart + 1 : 0}-{Math.min(pageStart + pageSize, allVisibleRows.length)} of {allVisibleRows.length}</span><Pagination size="small" current={currentPage} pageSize={pageSize} total={allVisibleRows.length} showSizeChanger pageSizeOptions={[50, 100, 250]} onChange={(nextPage, nextSize) => { setPageSize(nextSize); setPage(nextSize !== pageSize ? 1 : nextPage) }} /></div>
        {sheets.length > 1 && <div className="bulk-preview-sheet-tabs">{sheets.map((sheet, index) => <button type="button" key={sheet.name} className={index === activeSheet ? 'active' : ''} onClick={() => { setActiveSheet(index); setPage(1) }}>{sheet.name}<span>{sheet.rows.length}</span>{(sheet.issues?.length ?? 0) > 0 && <b>{sheet.issues?.length}</b>}</button>)}</div>}
      </div>
    </div>
  </Drawer>
}

function rebuildIssues(preview: BulkUploadPreviewState, uniqueFields: string[][], validateSheet: SheetValidator | undefined, activeSheet: number): BulkUploadPreviewState {
  if (!uniqueFields.length && !validateSheet) return preview
  const baseIssues = preview.issues.filter(issue => !issue.message.toLowerCase().includes('duplicates row'))
  if (preview.sheets?.length) {
    const globalOnly = baseIssues.filter(issue => issue.column === 'Client')
    const sheets = preview.sheets.map((sheet, index) => {
      if (activeSheet >= 0 && index !== activeSheet) return sheet
      const issues = validateSheet ? validateSheet(sheet) : [...(sheet.issues ?? []).filter(issue => !issue.message.toLowerCase().includes('duplicates row')), ...uniqueIssues(sheet.headers, sheet.rows, uniqueFields)]
      return { ...sheet, issues }
    })
    const issues = [...globalOnly, ...sheets.flatMap(sheet => (sheet.issues ?? []).map(issue => ({ ...issue, message: `${sheet.name}: ${issue.message}` })))]
    return { ...preview, rows: sheets.flatMap(sheet => sheet.rows), issues, sheets }
  }
  const issues = validateSheet ? [...baseIssues.filter(issue => issue.column === 'Client'), ...validateSheet(preview)] : [...baseIssues, ...uniqueIssues(preview.headers, preview.rows, uniqueFields)]
  return { ...preview, issues }
}

function uniqueIssues(headers: string[], rows: string[][], uniqueFields: string[][]): ImportPreviewIssue[] {
  const issues: ImportPreviewIssue[] = []
  for (const fields of uniqueFields) {
    const indexes = fields.map(field => headers.findIndex(header => header.replace(/[\s_-]/g, '').toLowerCase() === field.replace(/[\s_-]/g, '').toLowerCase()))
    if (indexes.some(index => index < 0)) continue
    const seen = new Map<string, number>()
    rows.forEach((row, index) => {
      const key = indexes.map(column => (row[column] ?? '').trim().toLowerCase()).join('|')
      if (!key.replace(/\|/g, '')) return
      const rowNumber = index + 2
      const first = seen.get(key)
      if (first) issues.push({ rowNumber, column: fields[fields.length - 1], message: `${fields.join(' + ')} duplicates row ${first}.` })
      else seen.set(key, rowNumber)
    })
  }
  return issues
}
