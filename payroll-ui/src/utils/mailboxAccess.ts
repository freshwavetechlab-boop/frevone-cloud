import type { AuthUser } from '../types/payroll'
import { isSelectedClientUser } from './clientAccess'

// A module's record permissions never imply access to the company mailbox.
export function canUseGlobalMailbox(user?: Pick<AuthUser, 'id' | 'clientId' | 'clientAccessMode' | 'permissions' | 'isActive' | 'mustChangePassword'> | null): boolean {
  return !!user && user.id > 0 && user.isActive && !user.mustChangePassword
    && user.clientId == null && !isSelectedClientUser(user) && user.permissions.includes('settings.manage')
}
