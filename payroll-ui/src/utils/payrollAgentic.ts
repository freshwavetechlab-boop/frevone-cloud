import type { AuthUser } from '../types/payroll'

export const payrollAgenticTasks = [
  { id: 'work-locations', title: 'Work locations · state, city and Metro category', permissions: ['settings.manage', 'client.settings.manage'] },
  { id: 'work-week', title: 'Working week / weekly-off master', permissions: ['settings.manage'] },
  { id: 'components', title: 'Salary components', permissions: ['settings.manage'] },
  { id: 'component-master', title: 'Create or edit a component master', permissions: ['settings.manage'] },
  { id: 'templates', title: 'Salary template and formulas', permissions: ['settings.manage', 'client.settings.manage'] },
  { id: 'location-rules', title: 'Location salary rules', permissions: ['settings.manage', 'client.settings.manage'] },
  { id: 'attendance-policy', title: 'Attendance policy', permissions: ['settings.manage', 'attendance.manage'] },
  { id: 'leave-policy', title: 'Leave policy', permissions: ['settings.manage', 'client.settings.manage'] },
  { id: 'shifts', title: 'Shift master', permissions: ['settings.manage', 'client.settings.manage'] },
  { id: 'holidays', title: 'Holidays', permissions: ['settings.manage', 'client.settings.manage'] },
  { id: 'employees', title: 'Employees · bulk upload or update', permissions: ['employees.manage'] },
  { id: 'assign-template', title: 'Assign salary template', permissions: ['employees.manage'] },
  { id: 'attendance', title: 'Monthly and location attendance', permissions: ['settings.manage', 'attendance.manage', 'payroll.run'] },
  { id: 'simulation', title: 'Check salary in simulator', permissions: ['settings.manage', 'client.settings.manage', 'payroll.run'] },
  { id: 'payroll', title: 'Review and run payroll', permissions: ['payroll.run'] },
] as const
export type PayrollAgenticTaskId = typeof payrollAgenticTasks[number]['id']
export type PayrollJourneyContext = { clientId: number; period: string; templateId?: number; employeeIds?: number[] }
export const payrollTask = (id: string) => payrollAgenticTasks.find(row => row.id === id)
export const availablePayrollTasks = (user?: Pick<AuthUser, 'isActive' | 'mustChangePassword' | 'permissions'>) =>
  !user?.isActive || user.mustChangePassword ? [] : payrollAgenticTasks.filter(task => task.permissions.some(permission => user.permissions.includes(permission)))
export const payrollMonth = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` }
export const payrollJourneyKey = (user: Pick<AuthUser, 'id' | 'clientId' | 'clientAccessMode'>) => `${user.id}:${user.clientAccessMode || ''}:${user.clientId || 0}`

export type PayrollToolKind = 'location-rules' | 'employees' | 'attendance' | 'payroll' | 'simulation' | 'shifts' | 'holidays'
export type PayrollToolRequest = { kind: PayrollToolKind; clientId: number; period: string; templateId?: number; componentIds?: string[]; employeeIds?: number[]; action?: 'insert' | 'update' | 'assign' | 'reconcile'; attendanceView?: 'Monthly inputs' | 'Date calendar' | 'Location calendar' }
export type PayrollToolReceipt = { checked: boolean; message: string }
