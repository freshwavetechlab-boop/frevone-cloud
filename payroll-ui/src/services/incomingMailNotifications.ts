import { getJsonResult } from './apiClient'
import { canUseGlobalMailbox } from '../utils/mailboxAccess'
import type { AuthUser } from '../types/payroll'

export type IncomingMailNotice = {
  id: number; subject: string; fromAddress: string; fromName: string; receivedAtUtc: string
  contextType?: 'Roster' | 'Offer' | null; contextId?: number | null; clientId?: number | null
}
export type IncomingMailNoticePage = { items: IncomingMailNotice[]; total: number; offset: number; limit: number }
export const emptyIncomingMailNotices = (): IncomingMailNoticePage => ({ items: [], total: 0, offset: 0, limit: 20 })
export function canReadIncomingMailNotices(user?: AuthUser | null) {
  return !!user && user.id > 0 && user.isActive && !user.mustChangePassword && (canUseGlobalMailbox(user)
    || user.permissions.some(permission => ['recruitment.offer.issue', 'recruitment.manage', 'settings.manage'].includes(permission))
    || user.clientId == null && user.roles.some(role => role.toLowerCase() === 'super_admin'))
}
export const incomingMailNoticeScope = (user?: AuthUser | null) => JSON.stringify(user ? [user.id, user.clientId, user.isActive, user.mustChangePassword,
  user.clientAccessMode, user.assignedClientIds, user.recruitmentScopeMode, user.recruitmentLocationIds, user.employeeId, user.permissions, user.roles] : [])
export async function getIncomingMailNotices(offset = 0, limit = 20) {
  const empty = emptyIncomingMailNotices()
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) return { ok: false, data: empty, status: 400, error: 'Choose a valid incoming email notification page.' }
  const result = await getJsonResult<IncomingMailNoticePage>(`/api/communication/mail-notifications?offset=${offset}&limit=${limit}`, empty, { loader: false, toast: false })
  if (!result.ok) return { ...result, data: empty }
  const value = result.data
  const valid = value && Array.isArray(value.items) && value.offset === offset && value.limit === limit && Number.isSafeInteger(value.total) && value.total >= value.items.length
    && value.items.length <= limit && new Set(value.items.map(item => item?.id)).size === value.items.length && value.items.every(item => item && Number.isSafeInteger(item.id) && item.id > 0
      && typeof item.subject === 'string' && typeof item.fromAddress === 'string' && typeof item.fromName === 'string' && typeof item.receivedAtUtc === 'string' && Number.isFinite(Date.parse(item.receivedAtUtc))
      && (item.contextType == null && item.contextId == null && item.clientId == null || ['Roster', 'Offer'].includes(item.contextType || '') && Number.isSafeInteger(item.contextId) && item.contextId! > 0 && Number.isSafeInteger(item.clientId) && item.clientId! > 0))
  return valid ? result : { ...result, ok: false, data: empty, error: 'Incoming email notifications could not be read. Refresh to retry.' }
}
