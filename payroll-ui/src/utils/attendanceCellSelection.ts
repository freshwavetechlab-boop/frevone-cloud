export type AttendanceCellAddress = { rowKey: string; date: string }

export const attendanceCellSelectionKey = (rowKey: string, date: string) => `${rowKey}|${date}`

/** The row key includes the work location for split-location calendars. */
export function selectAttendanceCell(current: ReadonlySet<string>, anchor: AttendanceCellAddress | null,
  target: AttendanceCellAddress, rowKeys: string[], dates: string[], extend: boolean) {
  const next = new Set(current)
  const row = rowKeys.indexOf(target.rowKey), column = dates.indexOf(target.date)
  if (row < 0 || column < 0) return next
  const startRow = anchor ? rowKeys.indexOf(anchor.rowKey) : -1, startColumn = anchor ? dates.indexOf(anchor.date) : -1
  if (extend && startRow >= 0 && startColumn >= 0) {
    for (let r = Math.min(row, startRow); r <= Math.max(row, startRow); r++)
      for (let c = Math.min(column, startColumn); c <= Math.max(column, startColumn); c++)
        next.add(attendanceCellSelectionKey(rowKeys[r], dates[c]))
  } else {
    const key = attendanceCellSelectionKey(target.rowKey, target.date)
    if (next.has(key)) next.delete(key)
    else next.add(key)
  }
  return next
}

/** Validate the whole pasted rectangle before the caller changes any attendance. */
export function planAttendancePaste<T>(text: string, rowKeys: string[], dates: string[], start: AttendanceCellAddress,
  parse: (value: string, rowKey: string, date: string) => T | null): { rowKey: string; date: string; value: T }[] {
  if (!text) return []
  const firstRow = rowKeys.indexOf(start.rowKey), firstColumn = dates.indexOf(start.date)
  if (firstRow < 0 || firstColumn < 0) throw Error('Choose a visible attendance cell before pasting.')
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const matrix = normalized.split('\n').map(row => row.split('\t'))
  if (matrix.length * matrix.reduce((width, row) => Math.max(width, row.length), 0) > 200000)
    throw Error('Paste at most 200,000 attendance cells at once.')
  if (firstRow + matrix.length > rowKeys.length || matrix.some(row => firstColumn + row.length > dates.length))
    throw Error('The pasted cells extend beyond the visible employees or selected attendance month. Nothing was changed.')
  const result: { rowKey: string; date: string; value: T }[] = []
  matrix.forEach((row, r) => row.forEach((value, c) => {
    const rowKey = rowKeys[firstRow + r], date = dates[firstColumn + c], parsed = parse(value, rowKey, date)
    if (parsed !== null) result.push({ rowKey, date, value: parsed })
  }))
  return result
}
