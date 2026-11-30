export type RecruitmentRequester = {
  userId: number
  displayName: string
  email: string
  clientId: number
}

export type RecruitmentRequesterSnapshot = {
  clientId: number
  rows: RecruitmentRequester[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string
}

export function eligibleRecruitmentRequesters(snapshot: RecruitmentRequesterSnapshot, clientId: number) {
  if (clientId <= 0 || snapshot.clientId !== clientId || snapshot.status !== 'ready') return []
  const seen = new Set<number>()
  return snapshot.rows.filter(row => {
    if (!Number.isInteger(row.userId) || row.userId <= 0 || row.clientId !== clientId || seen.has(row.userId)) return false
    seen.add(row.userId)
    return true
  })
}

export function recruitmentRequesterSelection(snapshot: RecruitmentRequesterSnapshot, clientId: number, currentId?: number | null, ownUserId?: number | null): number | null {
  const rows = eligibleRecruitmentRequesters(snapshot, clientId)
  if (rows.some(row => row.userId === currentId)) return currentId!
  if (rows.some(row => row.userId === ownUserId)) return ownUserId!
  return rows.length === 1 ? rows[0].userId : null
}

export function recruitmentRequesterOptions(snapshot: RecruitmentRequesterSnapshot, clientId: number, saved?: { clientId: number; requesterUserId?: number | null; requestedByName?: string } | null) {
  const options = eligibleRecruitmentRequesters(snapshot, clientId).map(row => ({ value: row.userId, label: `${row.displayName}${row.email ? ` · ${row.email}` : ''}` }))
  if (saved?.clientId === clientId && saved.requesterUserId && !options.some(row => row.value === saved.requesterUserId)) {
    options.push({ value: saved.requesterUserId, label: saved.requestedByName || `Saved requester (${saved.requesterUserId})` })
  }
  return options
}
