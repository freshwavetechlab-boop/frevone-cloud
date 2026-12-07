import { talentAcquisitionSettings, talentAcquisitionSettingsPath } from './talentAcquisitionSettings'
import { appSettingsMenus, leaveAttendanceMenus, securityMenus, settingsMenus, workflowMenus } from '../data/payrollDefaults'

export type NavigationVisibilityNode = { id: string; label: string; children?: NavigationVisibilityNode[] }
const slug = (value: string) => value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const leaf = (id: string, label: string): NavigationVisibilityNode => ({ id, label })
const group = (id: string, label: string, children: NavigationVisibilityNode[]): NavigationVisibilityNode => ({ id, label, children })
const payrollSetup = ['Tax Engine', 'Statutory Setup', 'Salary Components', 'Salary Templates', 'Payslip Templates']
const integrations = ['Notifications', 'AI Integration', 'Attendance API Integrator']
const reportNames: Record<string, string[]> = {
  'Payroll Reports': ['Salary Register', 'Employee Payroll History', 'Payslip Register', 'Excel Payslips', 'Payroll Summary', 'Component Ledger', 'Monthly Advice Report', 'Department Payroll Cost', 'Location Payroll Cost', 'Employee Wise Salary', 'Net Pay Report', 'Bank Transfer Report'],
  'Client Billing Report': ['Payrun Billing Basis', 'Payroll Cost Report'],
  'Employee Reports': ['Employee Master Report', 'Employee Directory', 'Active Employees', 'Employee Tenure Report'],
  'Attendance Reports': ['Daily Attendance', 'Monthly Attendance', 'Attendance Punches', 'Late Coming Report', 'Attendance Exception Report', 'Attendance Trend Analysis'],
  'Leave Reports': ['Leave Balance Report', 'Leave Accrual Report', 'Leave Utilization Report', 'Leave Without Pay Report', 'Leave Approval Status'],
  'Recruitment Reports': ['Open Requisitions', 'Recruitment Funnel', 'Candidate Pipeline', 'Time To Hire', 'Cost Per Hire'],
  'Onboarding Reports': ['Joining Tracker', 'Documentation Status', 'Induction Completion', 'Pending Onboarding Tasks'],
  'Separation Reports': ['Resignation Report', 'Attrition Report', 'Full & Final Tracker', 'Notice Period Tracker'],
  'Compliance Reports': ['PF Report', 'PF ECR Report', 'ESI Report', 'PT Report', 'Statutory Deduction Summary'],
  'Tax Reports': ['TDS Register', 'Tax Computation History', 'Employee Tax Projection', 'Form 16 Preparation Register', 'Tax Liability Report'],
  'Loan & Advance Reports': ['Loan Register', 'Loan Outstanding Report', 'EMI Recovery Report', 'Salary Advance Report'],
  'Cost Center Reports': ['Cost Center Salary Cost', 'Cost Center Headcount', 'Cost Center Variance', 'Cost Allocation Report'],
  'Department Reports': ['Department Headcount', 'Department Payroll Cost', 'Department Attrition', 'Department Attendance'],
  'Location Reports': ['Location Headcount', 'Location Payroll Cost', 'Location Attendance', 'Location Compliance Dashboard'],
  'Contractor Reports': ['Contractor Headcount', 'Contractor Attendance', 'Contractor Wage Cost', 'Contractor Billing Report'],
  'Audit Reports': ['User Activity Report', 'Login History', 'Data Change Log', 'Payroll Process Audit'],
  'MIS Reports': ['Monthly HR MIS', 'Monthly Payroll MIS', 'Workforce Summary', 'Executive Summary'],
  'Executive Dashboards': ['CEO Dashboard', 'CFO Dashboard', 'CHRO Dashboard'],
  'Scheduled Reports': ['Daily Reports', 'Weekly Reports', 'Monthly Reports', 'Delivery Configuration'],
  'Report Builder': ['Ad-hoc Report Builder', 'Saved Report Layouts', 'Shared Reports'],
}

// Stable navigation identifiers only. Showing a menu never grants its API permissions.
export const navigationVisibilityModules: NavigationVisibilityNode[] = [
  group('module:Dashboard', 'Dashboard', [leaf('/dashboard', 'Overview'), ...['workforce', 'payroll', 'attendance', 'approvals'].map(view => leaf(`/dashboard/${view}`, `${view[0].toUpperCase()}${view.slice(1)} dashboard`)), leaf('/dashboard/excel-payslips', 'Excel Dashboard')]),
  group('module:Settings', 'Settings', [
    ...settingsMenus.filter(item => !payrollSetup.includes(item) && !integrations.includes(item)).map(item => leaf(`/settings/${slug(item)}`, item)),
    group('group:settings:payroll-setup', 'Payroll setup', payrollSetup.map(item => leaf(`/settings/${slug(item)}`, item))),
    group('group:settings:talent-acquisition', 'Talent Acquisition', talentAcquisitionSettings.map(item => leaf(talentAcquisitionSettingsPath(item.key), item.label))),
    group('group:settings:leave-attendance', 'Leave & attendance', leaveAttendanceMenus.map(item => leaf(`/settings/leave-attendance/${slug(item)}`, item))),
  ]),
  group('module:Employees', 'Employees', [leaf('/employees/master', 'Employee Master'), leaf('/employees/communications', 'Employee Communication'), leaf('/employees/org-structure', 'Org Structure')]),
  group('module:LeaveAttendance', 'Leave & Attendance', [leaf('/attendance', 'Attendance Review')]),
  group('module:Payroll', 'Payroll', [leaf('/payroll/adjustments', 'Adjustments'), group('group:payroll:pay-run', 'Pay Run', [leaf('/payroll/regular', 'Regular Run'), leaf('/payroll/off-cycle', 'Off-cycle Run')]), leaf('/payroll/tax-profile', 'Employee Tax Profile'), leaf('/payroll/travel-advances', 'Travel Advances'), leaf('/pay-runs/history', 'Pay History')]),
  group('module:TalentAcquisition', 'Talent Acquisition', [
    group('group:recruitment:recruitment-workspaces', 'Talent Acquisition', [
      leaf('/recruitment/dashboard', 'Overview'), leaf('/recruitment/work-orders-and-sla', 'Work Orders'), leaf('/recruitment/hiring-pipeline', 'Hiring Pipeline'),
      group('group:recruitment:hiring-requests', 'Hiring', [leaf('/recruitment/requisitions', 'Hiring Requests'), leaf('/recruitment/requisitions?status=pending', 'Pending for approval'), leaf('/recruitment/open-positions', 'Vacancies'), leaf('/recruitment/job-postings', 'Job Postings')]),
      group('group:recruitment:candidates', 'Candidates', [leaf('/recruitment/applications', 'Applications'), group('group:recruitment:talent-pool', 'Talent Pool', [group('group:recruitment:global-talent-pool', 'Global Talent Pool', [leaf('/recruitment/talent-pool', 'Resume Bank'), leaf('/recruitment/talent-pool?pool=matches', 'ATS Matches'), leaf('/recruitment/talent-pool?pool=selected', 'Selected')]), leaf('/recruitment/talent-pool?pool=client', 'Client candidate profiles')])]),
      group('group:recruitment:interviews-offers', 'Interviews & Offers', [leaf('/recruitment/interview-queue', 'Schedule Interviews'), leaf('/recruitment/interviews', 'Interview Tracker'), group('group:recruitment:mom-negotiation', 'MoM & Negotiation', [leaf('/recruitment/mom-and-negotiation?section=negotiation', 'Negotiation & approvals'), leaf('/recruitment/mom-and-negotiation', 'MoM & stage documents')]), leaf('/recruitment/offers-and-pre-onboarding', 'Offers & Pre-boarding')]),
    ]),
  ]),
  group('module:Security', 'Security', [...securityMenus.map(item => leaf(`/security/${slug(item)}`, item)), group('group:security:integrations', 'Integrations', integrations.map(item => leaf(`/security/apps/${slug(item)}`, item))), group('group:security:app-settings', 'App Settings', appSettingsMenus.map(item => leaf(`/security/app-settings/${slug(item)}`, item)))]),
  group('module:Workflows', 'Workflows', [...workflowMenus.filter(item => item !== 'My Tasks').map(item => leaf(`/workflows/${slug(item)}`, item)), leaf('/tasks', 'My Tasks')]),
  group('module:Reports', 'Reports', Object.entries(reportNames).map(([name, reports]) => group(`/reports/${slug(name)}`, name, reports.map(report => leaf(`/reports/${slug(name)}?report=${slug(report)}`, report))))),
]

// The shell's outer TA heading is a presentation wrapper, not another choice.
// Keep the module's menus immediately available in the checkbox grid.
const talentModule = navigationVisibilityModules.find(node => node.id === 'module:TalentAcquisition')
if (talentModule?.children) talentModule.children = talentModule.children.flatMap(node => node.id === 'group:recruitment:recruitment-workspaces' ? node.children || [] : [node])

export function navigationDescendantIds(node: NavigationVisibilityNode): string[] {
  return [node.id, ...(node.children?.flatMap(navigationDescendantIds) || [])]
}

const ancestorIds = new Map<string, string[]>()
function index(nodes: NavigationVisibilityNode[], parents: string[] = []) {
  for (const node of nodes) { ancestorIds.set(node.id, parents); if (node.children) index(node.children, [...parents, node.id]) }
}
index(navigationVisibilityModules)

/** Ignore record/client/search parameters; only parameters selecting a menu matter. */
export function navigationRouteId(route: string): string {
  const [rawPath, query = ''] = route.split('?', 2)
  const path = rawPath.replace(/\/$/, '') || '/'
  const parameters = new URLSearchParams(query)
  if (path === '/recruitment/ats-screening') return '/recruitment/applications'
  if (path === '/workflows/my-tasks') return '/tasks'
  const menuKeys = path.startsWith('/reports/') ? ['report']
    : path === '/recruitment/talent-pool' ? ['pool']
      : path === '/recruitment/requisitions' ? ['status']
        : path === '/recruitment/mom-and-negotiation' ? ['section'] : []
  for (const key of menuKeys) {
    const value = parameters.get(key)
    const candidate = value ? `${path}?${key}=${value}` : ''
    if (candidate && ancestorIds.has(candidate)) return candidate
  }
  return path
}

export function navigationIsVisible(hiddenIds: readonly string[] | undefined, id: string): boolean {
  if (!hiddenIds?.length) return true
  const key = id.startsWith('/') ? navigationRouteId(id) : id
  const hidden = new Set(hiddenIds)
  if (hidden.has(key) || (ancestorIds.get(key) || []).some(parent => hidden.has(parent))) return false
  // Future routes remain usable, while hiding their module still hides its pages.
  const module = key.startsWith('/recruitment/') ? 'TalentAcquisition' : key.startsWith('/employees/') ? 'Employees'
    : key.startsWith('/payroll/') || key.startsWith('/pay-runs/') ? 'Payroll' : key.startsWith('/reports/') ? 'Reports'
      : key.startsWith('/settings/') ? 'Settings' : key.startsWith('/security/') ? 'Security'
        : key.startsWith('/workflows/') || key === '/tasks' ? 'Workflows' : key === '/attendance' ? 'LeaveAttendance'
          : key === '/dashboard' || key.startsWith('/dashboard/') ? 'Dashboard' : ''
  return !module || !hidden.has(`module:${module}`)
}

export function navigationVisibleRoutes(hiddenIds: readonly string[] | undefined, moduleId: string): string[] {
  const node = navigationVisibilityModules.find(module => module.id === moduleId)
  const visit = (item: NavigationVisibilityNode): string[] => !navigationIsVisible(hiddenIds, item.id) ? [] : item.children ? item.children.flatMap(visit) : item.id.startsWith('/') ? [item.id] : []
  return node ? visit(node) : []
}
