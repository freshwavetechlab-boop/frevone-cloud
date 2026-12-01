import type { DocumentRosterRow } from '../services/recruitmentDocumentService'

export const rosterMailTabs = ['Not sent', 'Queued', 'Sent', 'Failed', 'Unknown'] as const
export type RosterMailTab = 'All' | typeof rosterMailTabs[number]
export const rosterMailStatus = (row: Pick<DocumentRosterRow, 'offerMailStatus'>) => rosterMailTabs.find(status => status === row.offerMailStatus) || 'Unknown'
export const canEmailRosterRow = (row: Pick<DocumentRosterRow, 'offerMailStatus' | 'canEmailOffer'>) => row.canEmailOffer === true && ['Not sent', 'Failed'].includes(rosterMailStatus(row))
export const filterRosterMail = (rows: DocumentRosterRow[], tab: RosterMailTab) => tab === 'All' ? rows : rows.filter(row => rosterMailStatus(row) === tab)
export const rosterMailCounts = (rows: DocumentRosterRow[]) => Object.fromEntries(['All', ...rosterMailTabs].map(tab => [tab, tab === 'All' ? rows.length : rows.filter(row => rosterMailStatus(row) === tab).length])) as Record<RosterMailTab, number>
