import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Pagination } from 'antd'
import { attendanceCellSelectionKey } from '../utils/attendanceCellSelection'
import './AttendanceCalendarGrid.css'
import PageFooterPortal from './layout/PageFooterPortal'

export type AttendanceCalendarCell = { text: string; cls?: string; title?: string; hoursText?: string }
type Props<T> = {
  rows: T[]
  dates: string[]
  getRowKey: (row: T) => string
  renderIdentity: (row: T) => ReactNode
  getRowClassName?: (row: T) => string
  getCell: (row: T, date: string) => AttendanceCalendarCell
  isSelected?: (row: T, date: string) => boolean
  isEditing?: (row: T, date: string) => boolean
  renderEditor?: (row: T, date: string) => ReactNode
  isCellDisabled?: (row: T, date: string) => boolean
  onCellClick: (event: MouseEvent<HTMLTableCellElement>, row: T, date: string) => void
  onDateClick?: (date: string) => void
  onKeyboardSelect?: (row: T, date: string, extend: boolean, origin?: { row: T; date: string }) => void
  selectionToken?: unknown
  onPasteCells?: (text: string, row: T, date: string) => void
  onClearCells?: (row: T, date: string) => void
  selectedDate?: string
  selectionMode?: boolean
  disabled?: boolean
  emptyText?: string
  ariaLabel?: string
  identityHeader?: ReactNode
}

export default function AttendanceCalendarGrid<T>(p: Props<T>) {
  const cells = useRef(new Map<string, HTMLTableCellElement>())
  const [pagination, setPagination] = useState({ page: 1, size: 100 })
  const [tabKey, setTabKey] = useState<string | null>(null), [focusRequest, setFocusRequest] = useState(0)
  const pendingFocus = useRef<string | null>(null)
  const paged = p.rows.length > 100, pageCount = Math.max(1, Math.ceil(p.rows.length / pagination.size))
  const page = Math.min(pagination.page, pageCount), start = paged ? (page - 1) * pagination.size : 0
  const renderedRows = paged ? p.rows.slice(start, start + pagination.size) : p.rows
  const disabledCell = (row: T, date: string) => !!(p.disabled || p.isCellDisabled?.(row, date))
  const editableKeys = new Set<string>()
  for (const row of renderedRows) for (const date of p.dates) if (!disabledCell(row, date)) editableKeys.add(attendanceCellSelectionKey(p.getRowKey(row), date))
  const rovingKey = tabKey && editableKeys.has(tabKey) ? tabKey : editableKeys.values().next().value
  const inputTarget = (target: EventTarget | null) => target instanceof Element && !!target.closest('input,textarea,select,[contenteditable="true"]')
  useEffect(() => {
    if (p.disabled || typeof document === 'undefined' || inputTarget(document.activeElement)) return
    let key = pendingFocus.current
    pendingFocus.current = null
    if (!key && p.selectionToken !== undefined) {
      for (const row of renderedRows) {
        const date = p.dates.find(day => !disabledCell(row, day) && p.isSelected?.(row, day))
        if (date) { key = attendanceCellSelectionKey(p.getRowKey(row), date); break }
      }
    }
    const cell = key ? cells.current.get(key) : undefined
    if (cell) { setTabKey(key); cell.focus(); cell.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }
    // A normal value refresh must not steal focus; selection/page gestures own it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.selectionToken, page, pagination.size, p.disabled, focusRequest])
  const keyDown = (event: KeyboardEvent<HTMLTableCellElement>, row: T, date: string) => {
    if (disabledCell(row, date) || inputTarget(event.target)) return
    if ((event.key === 'Delete' || event.key === 'Backspace') && p.onClearCells) { event.preventDefault(); p.onClearCells(row, date); return }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.currentTarget.querySelector<HTMLButtonElement>('button.attendance-cell-label')?.click(); return }
    const rowIndex = p.rows.indexOf(row), dateIndex = p.dates.indexOf(date)
    const move = event.key === 'ArrowLeft' ? [0, -1] : event.key === 'ArrowRight' ? [0, 1] : event.key === 'ArrowUp' ? [-1, 0] : event.key === 'ArrowDown' ? [1, 0] : null
    if (!move) return
    let nextRowIndex = rowIndex + move[0], nextDateIndex = dateIndex + move[1]
    while (p.rows[nextRowIndex] && p.dates[nextDateIndex] && disabledCell(p.rows[nextRowIndex], p.dates[nextDateIndex])) {
      nextRowIndex += move[0]; nextDateIndex += move[1]
    }
    const nextRow = p.rows[nextRowIndex], nextDate = p.dates[nextDateIndex]
    if (!nextRow || !nextDate) return
    event.preventDefault()
    pendingFocus.current = attendanceCellSelectionKey(p.getRowKey(nextRow), nextDate)
    if (paged) setPagination(current => ({ ...current, page: Math.floor(nextRowIndex / current.size) + 1 }))
    setFocusRequest(current => current + 1)
    p.onKeyboardSelect?.(nextRow, nextDate, event.shiftKey, { row, date })
  }
  const paste = (event: ClipboardEvent<HTMLTableCellElement>, row: T, date: string) => {
    if (disabledCell(row, date) || !p.onPasteCells || inputTarget(event.target)) return
    event.preventDefault()
    p.onPasteCells(event.clipboardData.getData('text/plain'), row, date)
  }
  const copy = (event: ClipboardEvent<HTMLTableCellElement>, row: T, date: string) => {
    if (inputTarget(event.target)) return
    const selected: { r: number; c: number }[] = []
    p.rows.forEach((item, r) => p.dates.forEach((day, c) => { if (p.isSelected?.(item, day)) selected.push({ r, c }) }))
    let value = p.getCell(row, date).text
    if (selected.length) {
      let minRow = p.rows.length, maxRow = 0, minColumn = p.dates.length, maxColumn = 0
      for (const item of selected) { minRow = Math.min(minRow, item.r); maxRow = Math.max(maxRow, item.r); minColumn = Math.min(minColumn, item.c); maxColumn = Math.max(maxColumn, item.c) }
      const lines: string[] = []
      for (let r = minRow; r <= maxRow; r++) {
        const line: string[] = []
        for (let c = minColumn; c <= maxColumn; c++) line.push(p.isSelected?.(p.rows[r], p.dates[c]) ? p.getCell(p.rows[r], p.dates[c]).text : '')
        lines.push(line.join('\t'))
      }
      value = lines.join('\n')
    }
    event.preventDefault(); event.clipboardData.setData('text/plain', value)
  }
  const table = <table role="grid" aria-label={p.ariaLabel || 'Attendance calendar'} aria-rowcount={p.rows.length + 1}>
      <thead><tr><th className="employee-col" scope="col">{p.identityHeader || 'Employee'}</th>{p.dates.map(date => <th key={date} scope="col">
        <button disabled={p.disabled} type="button" className={p.selectedDate === date ? 'bulk-date-on' : ''} onClick={() => p.onDateClick?.(date)} aria-label={`Select attendance column ${date}`} title={`Select all filtered employees for ${date}`}>
          <b>{date.slice(8)}</b><em>{new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: 'short' })}</em><span>{new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}</span>
        </button>
      </th>)}</tr></thead>
      <tbody>{renderedRows.map((row, rowIndex) => <tr key={p.getRowKey(row)} aria-rowindex={start + rowIndex + 2} className={p.getRowClassName?.(row)}>
        <th className="employee-col" scope="row">{p.renderIdentity(row)}</th>{p.dates.map(date => {
          const cell = p.getCell(row, date), selected = !!p.isSelected?.(row, date), disabled = p.disabled || p.isCellDisabled?.(row, date)
          const cellKey = attendanceCellSelectionKey(p.getRowKey(row), date)
          return <td key={date} ref={element => { if (element) cells.current.set(cellKey, element); else cells.current.delete(cellKey) }} tabIndex={!disabled && cellKey === rovingKey ? 0 : -1}
            className={`${cell.cls || ''}${selected ? ' cell-selected' : ''}`} data-tip={selected ? `Selected - ${cell.title || cell.text}` : cell.title || cell.text}
            aria-selected={selected} aria-disabled={disabled || undefined} aria-label={`${p.getRowKey(row)} ${date} ${cell.text}`}
            onFocus={() => { if (!disabled) setTabKey(cellKey) }} onClick={event => { if (!disabled) p.onCellClick(event, row, date) }} onKeyDown={event => keyDown(event, row, date)} onPaste={event => paste(event, row, date)} onCopy={event => copy(event, row, date)}>
            {p.isEditing?.(row, date) ? <div className="attendance-cell-editor" onClick={event => event.stopPropagation()}>{p.renderEditor?.(row, date)}</div>
              : <button type="button" tabIndex={-1} disabled={disabled} className="attendance-cell-label" title={cell.title || cell.text}><span>{cell.text}</span>{cell.hoursText && <small>{cell.hoursText}</small>}</button>}
          </td>
        })}
      </tr>)}{!p.rows.length && <tr><td colSpan={p.dates.length + 1}>{p.emptyText || 'No employees match this review.'}</td></tr>}</tbody>
    </table>
  return <div className={`attendance-calendar-grid shared-attendance-calendar${p.selectionMode ? ' cell-selection-mode' : ''}`} style={paged ? { display: 'flex', flexDirection: 'column' } : undefined}>
    <div className="attendance-calendar-window" style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'auto' }}>{table}</div>
    {paged && <PageFooterPortal><div className="attendance-calendar-pagination" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: 8, flex: 'none', fontSize: 11 }}>
      <span>{start + 1}–{Math.min(start + pagination.size, p.rows.length)} of {p.rows.length} filtered rows. Selections and bulk actions include all filtered rows.</span>
      <Pagination size="small" current={page} pageSize={pagination.size} total={p.rows.length} showSizeChanger pageSizeOptions={[25, 50, 100]} onChange={(nextPage, size) => setPagination({ page: nextPage, size })} />
    </div></PageFooterPortal>}
  </div>
}
