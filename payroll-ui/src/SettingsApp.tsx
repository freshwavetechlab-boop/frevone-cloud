import TalentAcquisitionSettingsPage from './pages/TalentAcquisitionSettingsPage'
import { talentAcquisitionSettings, talentAcquisitionSetting, talentAcquisitionSettingsPath, type TalentAcquisitionSetting } from './utils/talentAcquisitionSettings'
import { clientChoice, clientSelectProps, ClientOptionLabel } from './components/ClientOption'
import ClientMetadataProvider from './components/ClientMetadataProvider'
import { Fragment, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AppstoreOutlined, BankOutlined, BellOutlined, DownOutlined, LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, UserOutlined } from '@ant-design/icons'
import { AgenticModeButton, AgenticModeProvider } from './components/agentic/AgenticModeProvider'
import { PayrollAgenticProvider } from './components/agentic/PayrollAgenticProvider'
import { Avatar, Badge, Button, Dropdown, Menu, Select, Tooltip, message } from 'antd'
import type { MenuProps } from 'antd'
import AppIcon from './components/AppIcon'
import type { IconName } from './components/AppIcon'
import AppPageHeader from './components/layout/AppPageHeader'
import AttachmentSettings from './components/AttachmentSettings'
import ClientConfigCheck from './components/ClientConfigCheck'
import EssSettings from './components/EssSettings'
import EngineMonitoring from './components/EngineMonitoring'
import FrevoPilot from './components/FrevoPilot'
import SecurityPanel from './components/SecurityPanel'
import NotificationSettings from './components/NotificationSettings'
import AiIntegrationSettings from './components/AiIntegrationSettings'
import AttendanceApiIntegrator from './components/AttendanceApiIntegrator'
import { recruitmentDashboardAccess } from './utils/recruitmentDashboardAccess'
import { navigationIsVisible, navigationVisibleRoutes } from './utils/navigationVisibility'
import { appSettingsMenus, leaveAttendanceMenus, org0, reportingMenus, securityMenus, settingsMenus, workflowMenus } from './data/payrollDefaults'
import DashboardPage, { type DashboardView } from './pages/DashboardPage'
import ExcelPayslipDashboard from './pages/ExcelPayslipDashboard'
import EmployeePage, { type EmployeePageView } from './pages/EmployeePage'
import EmployeeCommunicationPage from './pages/EmployeeCommunicationPage'
import LeaveAttendancePage from './pages/LeaveAttendancePage'
import type { LeaveAttendanceMenu } from './pages/LeaveAttendancePage'
import PayHistoryPage from './pages/PayHistoryPage'
import PayrollAttendancePage from './pages/PayrollAttendancePage'
import PayrollPage from './pages/PayrollPage'
import ReportingPage, { reportItems } from './pages/ReportingPage'
import { billingOnlySettings, canOpenReport, hasReportWorkspace } from './utils/workspaceAccess'
import { assignedClients, isSelectedClientUser, isUnrestrictedClientAdmin } from './utils/clientAccess'
import type { ReportDefinition, ReportingMenu } from './pages/ReportingPage'
import RecruitmentPage, { recruitmentViews, type RecruitmentPageView, type RecruitmentRequestNavigation } from './pages/RecruitmentPage'
import RecruitmentOfferClientSelect from './components/RecruitmentOfferClientSelect'
import { getJsonResult } from './services/apiClient'
import MyProfilePage from './pages/MyProfilePage'
import TravelAdvancesPage from './pages/TravelAdvancesPage'
import WorkflowPage from './pages/WorkflowPage'
import type { WorkflowMenu } from './pages/WorkflowPage'
import EmployeeTaxProfileManager from './components/EmployeeTaxProfileManager'
import WorkflowTasks from './components/WorkflowTasks'
import ActionNotifications from './components/ActionNotifications'
import PayrollInactivityNotifications from './components/PayrollInactivityNotifications'
import MailAutomationProvider from './components/MailAutomationProvider'
import { useAuthSession } from './components/AuthGate'
import { useTenantBrand } from './components/TenantBrandProvider'
import SettingsPage from './pages/SettingsPage'
import { getOrganization } from './services/settingsService'
import { getClients } from './services/payrollService'
import type { Client, Org } from './types/payroll'
import './OrganizationSetup.css'
import './ModuleDrawer.css'
import './SecurityDrawerCompact.css'
import './RecruitmentExperience.css'
import './AppShell.css'
import './PageContentScroll.css'

type ModuleCode = 'Dashboard' | 'Settings' | 'Employees' | 'Payroll' | 'LeaveAttendance' | 'TalentAcquisition' | 'Security' | 'Reports' | 'Workflows'
type SettingsTab = (typeof settingsMenus)[number]
type SecurityTab = (typeof securityMenus)[number]
type AppSettingsTab = (typeof appSettingsMenus)[number]
type PayrollTab = 'Regular Run' | 'Off-cycle Run' | 'Adjustments' | 'Employee Tax Profile' | 'Travel Advances'
type EmployeeTab = 'Employee Master' | 'Employee Communication' | 'Org Structure'
type SettingsSection = 'General' | 'LeaveAttendance' | 'TalentAcquisition'
const allPayrollSetupMenus: SettingsTab[] = ['Tax Engine', 'Statutory Setup', 'Salary Components', 'Salary Templates', 'Payslip Templates']
const integrationMenus: SettingsTab[] = ['Notifications', 'AI Integration', 'Attendance API Integrator']
const compactSidebarQuery = '(max-width: 640px)'
const productLogo = '/assets/FrevoOneLogo.png'
const productMark = '/favicon.svg'
const dashboardViews: DashboardView[] = ['overview', 'workforce', 'payroll', 'attendance', 'approvals']
const fallbackDashboardAccess = [{ code: 'overview', name: 'Overview Dashboard', description: 'Combined HR, payroll, attendance and approval summary.', route: '/dashboard', sortOrder: 10 }]
const excelDashboardAccess = { code: 'excel-payslips', name: 'Excel Dashboard', description: 'Excel Payslips batches, salary totals and monthly trends.', route: '/dashboard/excel-payslips', sortOrder: 60 }
const talentDashboardAccess = { code: 'recruitment', name: 'Talent Acquisition Dashboard', description: 'Hiring demand, candidates, interviews and recruitment SLA.', route: '/recruitment/dashboard', sortOrder: 70 }
type RecruitmentNavigationLeaf = { view: RecruitmentPageView; label: string; icon: IconName; query?: string }
type RecruitmentNavigationItem = RecruitmentNavigationLeaf | { key: string; label: string; icon: IconName; children: RecruitmentNavigationItem[] }
const recruitmentNavigation: Array<{
  key: string
  label: string
  icon: IconName
  children: RecruitmentNavigationItem[]
}> = [
  {
    key: 'recruitment-workspaces',
    label: 'Talent Acquisition',
    icon: 'talent',
    children: [
      { view: 'Dashboard', label: 'Overview', icon: 'dashboard' },
      { view: 'Work Orders & SLA', label: 'Work Orders', icon: 'document' },
      { view: 'Hiring Pipeline', label: 'Hiring Pipeline', icon: 'pipeline' },
      { key: 'hiring-requests', label: 'Hiring', icon: 'request', children: [
        { view: 'Requisitions', label: 'Hiring Requests', icon: 'request' },
        { view: 'Requisitions', label: 'Pending for approval', icon: 'request', query: 'status=pending' },
        { view: 'Open Positions', label: 'Vacancies', icon: 'job' },
        { view: 'Job Postings', label: 'Job Postings', icon: 'job' },
      ] },
      {
        key: 'candidates', label: 'Candidates', icon: 'candidate', children: [
          { view: 'Applications', label: 'Applications', icon: 'application' },
          { key: 'talent-pool', label: 'Talent Pool', icon: 'user', children: [
            { key: 'global-talent-pool', label: 'Global Talent Pool', icon: 'user', children: [
              { view: 'Talent Pool', label: 'Resume Bank', icon: 'document' },
              { view: 'Talent Pool', label: 'ATS Matches', icon: 'candidate', query: 'pool=matches' },
              { view: 'Talent Pool', label: 'Selected', icon: 'candidate', query: 'pool=selected' },
            ] },
            { view: 'Talent Pool', label: 'Client candidate profiles', icon: 'candidate', query: 'pool=client' },
          ] },
        ],
      },
      {
        key: 'interviews-offers', label: 'Interviews & Offers', icon: 'onboarding', children: [
          { view: 'Interview Queue', label: 'Schedule Interviews', icon: 'candidate' },
          { view: 'Interviews', label: 'Interview Tracker', icon: 'onboarding' },
          { key: 'mom-negotiation', label: 'MoM & Negotiation', icon: 'document', children: [
            { view: 'MoM & Negotiation', label: 'Negotiation & approvals', icon: 'document', query: 'section=negotiation' },
            { view: 'MoM & Negotiation', label: 'MoM & stage documents', icon: 'document' },
          ] },
          { view: 'Offers & Pre-Onboarding', label: 'Offers & Pre-boarding', icon: 'document' },
        ],
      },
    ],
  },
]
const recruitmentLeaves = (items: RecruitmentNavigationItem[]): RecruitmentNavigationLeaf[] => items.flatMap(item => 'view' in item ? [item] : recruitmentLeaves(item.children))
const recruitmentNavigationLeaves = recruitmentLeaves(recruitmentNavigation)
const recruitmentNavigationView = (view: RecruitmentPageView): RecruitmentPageView => {
  if (view === 'ATS Screening') return 'Applications'
  return view
}
const recruitmentNavigationLabel = (view: RecruitmentPageView, query = '') => {
  const canonicalView = recruitmentNavigationView(view)
  return recruitmentNavigationLeaves.find(item => item.view === canonicalView && (item.query || '') === query)?.label ?? view
}

const recruitmentDescriptions: Record<string, string> = {
  Overview: 'Hiring demand, approvals, open roles and joining targets in one concise view.',
  'Hiring Requests': 'Raise and approve hiring needs.',
  Vacancies: 'Track approved seats and remaining openings.',
  'Job Postings': 'Publish jobs and manage application links.',
  Jobs: 'Prepare governed role profiles and publish approved openings through the right channels.',
  Candidates: 'Manage reusable talent profiles, applications and explainable ATS screening.',
  Applications: 'Review applications received through published job links and position-linked manual resume uploads.',
  'Global Talent Pool': 'Maintain reusable candidate profiles, resumes, experience and consent details.',
  'Work Orders': 'Register each client hiring order once, then create role-wise Hiring Requests from it.',
  'Hiring Pipeline': 'Follow client demand and candidates through each stage of the hiring journey.',
  'Interviews & Offers': 'Schedule interviews, send invites, capture panel feedback and manage offers.',
}

const surfaceDescriptions: Record<string, string> = {
  Organization: 'Maintain company identity, registered offices and statutory organization details.',
  Clients: 'Manage client entities, payroll scope and operational ownership.',
  'Work Locations': 'Maintain client locations used across employee, attendance and payroll processes.',
  'Dropdown Masters': 'Govern reusable master values used by forms and business processes.',
  Attachments: 'Configure secure document categories, storage behavior and verification requirements.',
  'Client Config Check': 'Run a client-wise readiness audit across payroll, attendance, billing, travel, recruitment and notifications.',
  'Tax Engine': 'Configure income-tax rules, slabs and calculation behavior for payroll.',
  'Statutory Setup': 'Maintain provident fund, insurance and statutory payroll configuration.',
  'Client Billing Configuration': 'Define payroll billing rules, rates and client charge behavior.',
  'Travel & Expense Policies': 'Configure eligibility, limits and approval rules for employee claims.',
  'Salary Components': 'Maintain earnings, deductions, benefits and calculation behavior.',
  'Salary Templates': 'Build reusable salary structures from approved payroll components.',
  'Payslip Templates': 'Configure the presentation and sections used in employee payslips.',
  Notifications: 'Manage delivery channels, templates, rules and message audit visibility.',
  'AI Integration': 'Configure encrypted, client-scoped AI providers and verify their connection health.',
  'Attendance API Integrator': 'Configure client attendance APIs, field mappings and sync schedules.',
  'Scheduled Jobs': 'Review recurring background jobs, schedules and recent execution status.',
  'Attendance Policies': 'Define attendance rules, shifts and payability behavior by client.',
  'Leave Types': 'Maintain leave categories, eligibility and accrual rules.',
  Holiday: 'Maintain client calendars and location-specific holidays.',
  Attendance: 'Configure attendance processing and source behavior.',
  'Geo-Fencing': 'Define permitted attendance locations and geographic boundaries.',
  'Import Balance': 'Validate and import employee opening leave balances.',
  'Employee Master': 'Maintain searchable employee records, statutory details and salary information.',
  'Employee Communication': 'Manage private employee conversations and targeted communication campaigns.',
  'Org Structure': 'Review reporting lines, organizational units and client hierarchy.',
  'Attendance Review': 'Review attendance readiness, exceptions and payability before payroll processing.',
  Users: 'Manage user identities, access scope and account status.',
  Roles: 'Define role-based capabilities and business access boundaries.',
  Audit: 'Review immutable security and administrative activity evidence.',
  'ESS Settings': 'Configure employee self-service access and supported capabilities.',
  'Storage Servers': 'Configure governed storage providers for HRMS documents.',
  'Engine Monitor': 'Review live workload, latency, failures and API process health across heavy services.',
  'Workflow Setup': 'Define approval activities, approvers and the actions that start them.',
  'API Catalog': 'Review supported request paths when connecting screen actions to workflows.',
  'Department Head Assignments': 'Map each department to the user responsible for its approvals.',
  'My Tasks': 'Review assigned approvals and complete the work currently waiting for you.',
  'Workflow History': 'Review workflow requests, current outcomes and their complete approval trail.',
  'Regular Run': 'Prepare, validate and process the regular payroll cycle.',
  'Off-cycle Run': 'Process controlled payroll outside the regular cycle.',
  Adjustments: 'Import and review controlled payroll adjustments before final processing.',
  'Employee Tax Profile': 'Review declarations and employee-level income-tax configuration.',
  'Travel Advances': 'Manage employee travel advances, settlement and payroll recovery.',
  'Pay History': 'Review completed and in-progress payroll runs with their payment trail.',
  'My Profile': 'Review your account details, employment documents and personal preferences.',
}

const modules: { code: ModuleCode | 'Reports'; label: string; icon: IconName; description: string; disabled?: boolean }[] = [
  { code: 'Dashboard', label: 'Dashboard', icon: 'dashboard', description: 'Client-wise payroll, attendance and approval overview.' },
  { code: 'Settings', label: 'Settings', icon: 'settings', description: 'Configure organization, clients and payroll setup.' },
  { code: 'Employees', label: 'Employees', icon: 'employees', description: 'Manage employee master, salary and statutory profile.' },
  { code: 'LeaveAttendance', label: 'Leave & Attendance', icon: 'calendar', description: 'Review attendance before payroll processing.' },
  { code: 'Payroll', label: 'Payroll', icon: 'payruns', description: 'Run payroll, compare variances and review history.' },
  { code: 'TalentAcquisition', label: 'Talent Acquisition', icon: 'job', description: 'Monitor requisitions and open positions.' },
  { code: 'Security', label: 'Security', icon: 'security', description: 'Control users, roles, permissions and audit evidence.' },
  { code: 'Workflows', label: 'Workflows', icon: 'workflow', description: 'Configure reusable approval workflows and tasks.' },
  { code: 'Reports', label: 'Reports', icon: 'reports', description: 'Client-scoped reporting and analytics.' }
]

const menuInitial = (label: string) => (label.match(/[A-Za-z0-9]+/g) ?? [])
  .filter(word => !['and', 'of', 'the'].includes(word.toLowerCase()))
  .slice(0, 2)
  .map(word => word[0].toUpperCase())
  .join('') || '*'
const navAttrs = (label: string) => ({ title: label, 'data-initial': menuInitial(label) })
const menuIcon = (label: string): IconName => {
  const value = label.toLowerCase()
  if (value.includes('task')) return 'tasks'
  if (value.includes('dashboard')) return 'dashboard'
  if (value.includes('adjust')) return 'adjustments'
  if (value.includes('run') || value.includes('pay run')) return 'run'
  if (value.includes('history')) return 'history'
  if (value.includes('tax') || value.includes('statutory') || value.includes('tds')) return 'tax'
  if (value.includes('employee')) return 'employees'
  if (value.includes('recruit') || value.includes('talent') || value.includes('position')) return 'employees'
  if (value.includes('org')) return 'org'
  if (value.includes('attendance')) return 'attendance'
  if (value.includes('leave') || value.includes('holiday')) return value.includes('holiday') ? 'holiday' : 'calendar'
  if (value.includes('client')) return 'building'
  if (value.includes('location')) return 'location'
  if (value.includes('dropdown')) return 'dropdown'
  if (value.includes('salary template') || value.includes('payslip template')) return 'template'
  if (value.includes('component')) return 'component'
  if (value.includes('workflow')) return 'workflow'
  if (value.includes('notification')) return 'notification'
  if (value.includes('integration') || value === 'ai') return 'api'
  if (value.includes('scheduled') || value.includes('job')) return 'job'
  if (value.includes('billing')) return 'billing'
  if (value.includes('advance')) return 'money'
  if (value.includes('payroll') || value.includes('pay')) return 'payruns'
  if (value.includes('report') || value.includes('mis') || value.includes('dashboard')) return 'reports'
  if (value.includes('security')) return 'security'
  if (value.includes('user')) return 'user'
  if (value.includes('role')) return 'role'
  if (value.includes('audit')) return 'shield'
  if (value.includes('setting')) return 'settings'
  return 'document'
}
const menuLabel = (label: string, icon: IconName | null = menuIcon(label)) => <span className="menu-label" data-initial={menuInitial(label)}>{icon && <AppIcon name={icon} />}<span>{label}</span></span>
const menuContent = (label: string, detail?: string, icon: IconName | null = menuIcon(label)) => <>{menuLabel(label, icon)}{detail && <small>{detail}</small>}</>
const payrollSetupIcons: Partial<Record<SettingsTab, IconName>> = {
  'Tax Engine': 'tax',
  'Statutory Setup': 'shield',
  'Salary Components': 'component',
  'Salary Templates': 'template',
  'Payslip Templates': 'payslip',
}
const leaveAttendanceIcons: Record<LeaveAttendanceMenu, IconName> = {
  'Shift Master': 'attendance',
  'Attendance Policies': 'settings',
  'Leave Types': 'calendar',
  Holiday: 'holiday',
  Attendance: 'attendance',
  'Geo-Fencing': 'location',
  'Import Balance': 'document',
}
const appSettingsIcons: Record<AppSettingsTab, IconName> = {
  'ESS Settings': 'apps',
  'Storage Servers': 'server',
  'Engine Monitor': 'dashboard',
}
const generalSettingsIcons: Partial<Record<SettingsTab, IconName>> = {
  Organization: 'org',
  Clients: 'building',
  'Work Locations': 'location',
  'Dropdown Masters': 'dropdown',
  Attachments: 'paperclip',
  'Client Config Check': 'shield',
  'Client Billing Configuration': 'billing',
  'Travel & Expense Policies': 'money',
  Notifications: 'notification',
  'AI Integration': 'api',
  'Attendance API Integrator': 'api',
  'Scheduled Jobs': 'history',
}
const employeeMenuIcons: Record<EmployeeTab, IconName> = {
  'Employee Master': 'employees',
  'Employee Communication': 'notification',
  'Org Structure': 'org',
}
const securityMenuIcons: Record<SecurityTab, IconName> = { Users: 'user', Roles: 'role', Audit: 'shield' }
const workflowMenuIcons: Record<WorkflowMenu, IconName> = {
  'Workflow Setup': 'workflow',
  'API Catalog': 'api',
  'Department Head Assignments': 'org',
  'My Tasks': 'tasks',
  'Workflow History': 'history',
}

const slug = (value: string) => value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const fromSlug = <T extends string>(items: readonly T[], value: string | undefined, fallback: T) => items.find(item => slug(item) === value) ?? fallback
const menuClickIsNewTabIntent = (event: MouseEvent<HTMLAnchorElement>) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
const modulePaths: Record<ModuleCode, string> = {
  Dashboard: '/dashboard',
  Payroll: '/payroll/regular',
  LeaveAttendance: '/attendance',
  Employees: '/employees/master',
  TalentAcquisition: '/recruitment/dashboard',
  Security: '/security/users',
  Workflows: '/workflows/workflow-setup',
  Settings: '/settings/organization',
  Reports: '/reports/payroll-reports'
}

export default function SettingsApp() {
  const session = useAuthSession()
  const tenantBrand = useTenantBrand()
  const currentUser = session?.user
  const grantedPermissions = new Set(currentUser?.permissions ?? [])
  const permissions = currentUser?.permissions ?? []
  const permissionsKey = permissions.join(',')
  const billingOnly = billingOnlySettings(permissions)
  const selectedClientAccess = isSelectedClientUser(currentUser)
  const assignedClientKey = assignedClients(currentUser).join(',')
  const excelAdminAccess = isUnrestrictedClientAdmin(currentUser)
  const hiddenNavigationIds = currentUser?.hiddenNavigationIds
  const navigationVisible = (id: string) => navigationIsVisible(hiddenNavigationIds, id)
  const authorizedReportItems = (menu: ReportingMenu) => reportItems(menu).filter(report => canOpenReport(permissions, menu, report.code, excelAdminAccess))
  const permittedReportItems = (menu: ReportingMenu) => authorizedReportItems(menu).filter(report => navigationVisible(`/reports/${slug(menu)}?report=${slug(report.name)}`))
  const hasAnyPermission = (...codes: string[]) => codes.some(code => grantedPermissions.has(code))
  const clientScopedAdmin = selectedClientAccess || Boolean(currentUser?.clientId && !grantedPermissions.has('security.manage'))
  const canManageApps = !selectedClientAccess && currentUser?.clientId == null && hasAnyPermission('settings.manage')
  const canManageSecurity = !selectedClientAccess && hasAnyPermission('security.manage', 'client.users.manage', 'client.roles.assign')
  const isSuperAdmin = Boolean(!selectedClientAccess && currentUser?.clientId == null && currentUser?.roles.some(role => role.toLowerCase() === 'super_admin'))
  const [hasAssignedInterviews, setHasAssignedInterviews] = useState(false)
  const interviewOnly = !isSuperAdmin && !hasAnyPermission('settings.manage', 'recruitment.manage', 'recruitment.interview.schedule')
    && !Array.from(grantedPermissions).some(permission => permission.startsWith('recruitment.') && permission !== 'recruitment.interview.panel')
  useEffect(() => {
    let active = true
    const refresh = () => { void getJsonResult<unknown[]>('/api/recruitment/interviews', [], { loader: false, toast: false }).then(result => { if (active) setHasAssignedInterviews(result.ok && result.data.length > 0) }) }
    refresh()
    window.addEventListener('hrms:actions-changed', refresh)
    window.addEventListener('focus', refresh)
    return () => { active = false; window.removeEventListener('hrms:actions-changed', refresh); window.removeEventListener('focus', refresh) }
  }, [currentUser?.id])
  const canUseModule = (code: ModuleCode | 'Reports') => {
    if (code === 'Dashboard') return true
    if (code === 'Employees') return hasAnyPermission('employees.view', 'employees.manage')
    if (code === 'Payroll') return hasAnyPermission('payroll.run', 'payroll.approve', 'payroll.payments')
    if (code === 'LeaveAttendance') return hasAnyPermission('attendance.manage', 'leave.manage', 'mss.attendance.manage', 'mss.attendance.client.manage')
    if (code === 'TalentAcquisition') return hasAssignedInterviews || isSuperAdmin || hasAnyPermission('settings.manage') || Array.from(grantedPermissions).some(permission => permission.startsWith('recruitment.'))
    if (code === 'Security') return canManageSecurity || canManageApps
    if (code === 'Workflows') return !selectedClientAccess && hasAnyPermission('workflow.manage', 'settings.manage', 'client.settings.manage')
    if (code === 'Settings') return hasAnyPermission('settings.manage', 'client.settings.manage', 'billing.manage')
    if (code === 'Reports') return hasReportWorkspace(permissions)
    return false
  }
  const canAccessModule = (code: ModuleCode | 'Reports') => canUseModule(code) && navigationVisible(`module:${code}`) && navigationVisibleRoutes(hiddenNavigationIds, `module:${code}`).length > 0
  const sidebarRef = useRef<HTMLElement | null>(null)
  const canManageStatutory = Boolean(session?.user.permissions.includes('tax.statutory.manage'))
  const canViewEmployeeCommunication = Boolean(session?.user.permissions.includes('employee.communication.view'))
  const routeLocation = useLocation()
  const navigate = useNavigate()
  const isPayHistory = routeLocation.pathname === '/pay-runs/history'
  const isProfile = routeLocation.pathname === '/profile'
  const savedTab = localStorage.getItem('payroll.tab') as SettingsTab | null
  const savedSecurityTab = localStorage.getItem('payroll.securityTab') as SecurityTab | null
  const savedLeaveAttendanceTab = localStorage.getItem('payroll.leaveAttendanceTab') as LeaveAttendanceMenu | null
  const savedReportingTab = localStorage.getItem('payroll.reportingTab') as ReportingMenu | null
  const savedWorkflowTab = localStorage.getItem('payroll.workflowTab') as WorkflowMenu | null
  const payrollSetupMenus = allPayrollSetupMenus.filter(item => item !== 'Statutory Setup' || canManageStatutory)
  const visibleAppSettingsMenus = appSettingsMenus.filter(item => item !== 'Engine Monitor' || isSuperAdmin)
  const routeParts = routeLocation.pathname.split('/').filter(Boolean)
  const initialReportingTab = routeParts[0] === 'reports' ? fromSlug(reportingMenus, routeParts.at(-1), 'Payroll Reports')
    : savedReportingTab && reportingMenus.includes(savedReportingTab) ? savedReportingTab : 'Payroll Reports'
  const dashboardView = routeParts[0] === 'dashboard' && dashboardViews.includes(routeParts[1] as DashboardView) ? routeParts[1] as DashboardView : 'overview'
  const isExcelDashboard = routeParts[0] === 'dashboard' && routeParts[1] === 'excel-payslips' && excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view')
  const [requestNavigation, setRequestNavigation] = useState<RecruitmentRequestNavigation | null>(null)
  const recruitmentView = routeParts[0] === 'recruitment' ? fromSlug(recruitmentViews, routeParts[1], 'Dashboard') : 'Dashboard'
  const recruitmentQuery = new URLSearchParams(routeLocation.search)
  const recruitmentNavQuery = recruitmentView === 'Talent Pool'
    ? ['matches', 'selected', 'client'].includes(recruitmentQuery.get('pool') || '') ? 'pool=' + recruitmentQuery.get('pool') : ''
    : recruitmentView === 'MoM & Negotiation' && recruitmentQuery.get('section') === 'negotiation' ? 'section=negotiation'
    : recruitmentView === 'Requisitions' && requestNavigation?.workflowEnabled !== false && recruitmentQuery.get('status') === 'pending' ? 'status=pending' : ''
  const recruitmentNavKey = (item: RecruitmentNavigationLeaf) => slug(item.view) + (item.query ? '?' + item.query : '')
  const recruitmentMenuItems = (items: RecruitmentNavigationItem[]): NonNullable<MenuProps['items']> => items.flatMap<NonNullable<MenuProps['items']>[number]>(item => {
    if ('view' in item) {
      if (!navigationVisible(`/recruitment/${slug(item.view)}${item.query ? '?' + item.query : ''}`) || item.query === 'status=pending' && requestNavigation?.workflowEnabled === false) return []
      return [{ key: recruitmentNavKey(item), label: menuLabel(item.label + (item.view === 'Open Positions' && requestNavigation ? ' (' + requestNavigation.openPositions + ')' : item.query === 'status=pending' && requestNavigation ? ' (' + requestNavigation.pendingApproval + ')' : ''), item.icon) }]
    }
    const children = recruitmentMenuItems(item.children)
    return navigationVisible(`group:recruitment:${item.key}`) && children.length ? [{ key: 'recruitment-' + item.key, label: menuLabel(item.label, item.icon), children }] : []
  })
  const securityAppSettingsTab: AppSettingsTab | null = routeParts[0] === 'security' && routeParts[1] === 'app-settings'
    ? fromSlug(appSettingsMenus, routeParts[2], 'ESS Settings')
    : null
  const securityAppsTab = routeParts[0] === 'security' && routeParts[1] === 'apps'
    ? fromSlug(integrationMenus, routeParts[2], 'Notifications') : null
  const routeModule = (() : ModuleCode => {
    if (routeParts[0] === 'pay-runs' || routeParts[0] === 'payroll') return 'Payroll'
    if (routeParts[0] === 'attendance') return 'LeaveAttendance'
    if (routeParts[0] === 'employees') return 'Employees'
    if (routeParts[0] === 'recruitment') return 'TalentAcquisition'
    if (routeParts[0] === 'security') return 'Security'
    if (routeParts[0] === 'reports') return 'Reports'
    if (routeParts[0] === 'workflows') return 'Workflows'
    if (routeParts[0] === 'settings') return 'Settings'
    return 'Dashboard'
  })()
  const moduleForDestination = (destination: string): ModuleCode => destination.startsWith('/recruitment/') ? 'TalentAcquisition'
    : destination.startsWith('/employees/') ? 'Employees' : destination.startsWith('/payroll/') || destination.startsWith('/pay-runs/') ? 'Payroll'
      : destination.startsWith('/settings/') ? 'Settings' : destination.startsWith('/security/') ? 'Security'
        : destination.startsWith('/reports/') ? 'Reports' : destination.startsWith('/workflows/') ? 'Workflows'
          : destination === '/attendance' ? 'LeaveAttendance' : 'Dashboard'
  const canUseDestination = (destination: string) => {
    if (!navigationVisible(destination)) return false
    if (destination === '/tasks') return true
    const code = moduleForDestination(destination)
    if (!canUseModule(code)) return false
    if (destination.startsWith('/reports/')) return reportingMenus.some(menu => permittedReportItems(menu).some(report => destination === `/reports/${slug(menu)}?report=${slug(report.name)}`))
    if (destination.startsWith('/security/apps/')) return canManageApps
    if (destination.startsWith('/security/app-settings/')) return canManageSecurity && !clientScopedAdmin && (!destination.endsWith('/engine-monitor') || isSuperAdmin)
    if (destination.startsWith('/security/')) return canManageSecurity && (!destination.endsWith('/audit') || grantedPermissions.has('audit.view'))
    if (destination === '/employees/communications') return canViewEmployeeCommunication
    if (destination === '/payroll/tax-profile') return hasAnyPermission('employees.view', 'employees.manage')
    if (destination.startsWith('/settings/')) {
      if (billingOnly) return destination === '/settings/client-billing-configuration'
      if (destination === '/settings/statutory-setup' && !canManageStatutory) return false
      if (integrationMenus.some(item => destination === `/settings/${slug(item)}`)) return false
      if (clientScopedAdmin) return destination.startsWith('/settings/leave-attendance/') || ['/settings/salary-templates', '/settings/payslip-templates', '/settings/work-locations'].includes(destination)
    }
    if (destination.startsWith('/workflows/') && !hasAnyPermission('workflow.manage')) return destination === '/workflows/api-catalog'
    if (destination.startsWith('/recruitment/') && interviewOnly) return destination === '/recruitment/interviews'
    if (destination === '/dashboard/excel-payslips') return excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view')
    return true
  }
  const firstVisibleDestination = (moduleCode?: ModuleCode) => (moduleCode ? [moduleCode] : modules.map(module => module.code))
    .filter(code => canAccessModule(code)).flatMap(code => navigationVisibleRoutes(hiddenNavigationIds, `module:${code}`)).find(canUseDestination)
  const visibleModules = modules.filter(module => canAccessModule(module.code) && navigationVisibleRoutes(hiddenNavigationIds, `module:${module.code}`).some(canUseDestination))
  const hiddenNavigationKey = hiddenNavigationIds?.join('|') || ''
  const routeIsTasks = routeParts[0] === 'tasks'
  const initialModule: ModuleCode = routeIsTasks ? 'Dashboard' : routeModule
  const [tab, setActiveTab] = useState<SettingsTab>(savedTab && settingsMenus.includes(savedTab) && (savedTab !== 'Statutory Setup' || canManageStatutory) ? savedTab : 'Organization')
  const [navOpen, setNavOpen] = useState(() => typeof window === 'undefined' || !window.matchMedia(compactSidebarQuery).matches)
  const [mobileShell, setMobileShell] = useState(() => typeof window !== 'undefined' && window.matchMedia(compactSidebarQuery).matches)
  const [appDrawerOpen, setAppDrawerOpen] = useState(false), [showMyTasks, setShowMyTasks] = useState(false)
  const [collapsedFlyout, setCollapsedFlyout] = useState<string | null>(null)
  const [payrollSetupOpen, setPayrollSetupOpen] = useState(() => allPayrollSetupMenus.includes(savedTab ?? 'Organization'))
  const [integrationsOpen, setIntegrationsOpen] = useState(() => securityAppsTab !== null)
  const [leaveAttendanceOpen, setLeaveAttendanceOpen] = useState(false)
  const [securityAppSettingsOpen, setSecurityAppSettingsOpen] = useState(() => securityAppSettingsTab !== null)
  const [talentSettingsOpen, setTalentSettingsOpen] = useState(false)
  const [talentSettingsTab, setTalentSettingsTab] = useState<TalentAcquisitionSetting>('general')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('General')
  const [securityTab, setSecurityTab] = useState<SecurityTab>(savedSecurityTab && securityMenus.includes(savedSecurityTab) ? savedSecurityTab : 'Users')
  const [employeeTab, setEmployeeTab] = useState<EmployeeTab>('Employee Master')
  const [payrollTab, setPayrollTab] = useState<PayrollTab>((localStorage.getItem('payroll.payrollTab') as PayrollTab | null) ?? 'Regular Run')
  const [leaveAttendanceTab, setLeaveAttendanceTab] = useState<LeaveAttendanceMenu>(savedLeaveAttendanceTab && leaveAttendanceMenus.includes(savedLeaveAttendanceTab) ? savedLeaveAttendanceTab : 'Attendance Policies')
  const [reportingTab, setReportingTab] = useState<ReportingMenu>(initialReportingTab)
  const [workflowTab, setWorkflowTab] = useState<WorkflowMenu>(savedWorkflowTab && workflowMenus.includes(savedWorkflowTab) ? savedWorkflowTab : 'Workflow Setup')
  const [reportingReport, setReportingReport] = useState<ReportDefinition>(() => {
    const reports = reportItems(initialReportingTab)
    const requested = routeParts[0] === 'reports' ? new URLSearchParams(routeLocation.search).get('report') : null
    return reports.find(report => slug(report.name) === requested) ?? reports[0]
  })
  const [mainModule, setMainModule] = useState<ModuleCode>(initialModule)
  const [shellOrg, setShellOrg] = useState<Org>(org0)
  const [scopedClient, setScopedClient] = useState<Client | null>(null)
  const [assignedClientOptions, setAssignedClientOptions] = useState<Client[]>([])
  const [assignedClientLoading, setAssignedClientLoading] = useState(false)
  useEffect(() => {
    let active = true
    if (!selectedClientAccess) { setAssignedClientOptions([]); setAssignedClientLoading(false); return }
    setAssignedClientLoading(true)
    const allowed = new Set(assignedClients(currentUser))
    void getClients(true, true).then(rows => { if (active) setAssignedClientOptions(rows.filter(row => allowed.has(row.id) && row.isActive)) }).finally(() => { if (active) setAssignedClientLoading(false) })
    return () => { active = false }
  }, [selectedClientAccess, assignedClientKey, currentUser?.id, currentUser?.clientId])
  const activeModule = visibleModules.find(module => module.code === mainModule) ?? modules.find(module => module.code === mainModule) ?? modules[0]
  const dashboardAccess = [...(currentUser?.dashboardAccess?.length ? currentUser.dashboardAccess : fallbackDashboardAccess)]
    .filter(item => item.code !== excelDashboardAccess.code || excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view'))
  if (excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view') && !dashboardAccess.some(item => item.code === excelDashboardAccess.code)) dashboardAccess.push(excelDashboardAccess)
  const talentAccess = recruitmentDashboardAccess(currentUser?.permissions || [])
  if ((talentAccess.positions || talentAccess.cases || talentAccess.requisitions || talentAccess.applications || talentAccess.interviews || talentAccess.offers) && !dashboardAccess.some(item => item.code === talentDashboardAccess.code)) dashboardAccess.push(talentDashboardAccess)
  for (let index = dashboardAccess.length - 1; index >= 0; index--) if (!navigationVisible(dashboardAccess[index].route)) dashboardAccess.splice(index, 1)
  if (!dashboardAccess.length && !hiddenNavigationKey) dashboardAccess.push(...fallbackDashboardAccess)
  dashboardAccess.sort((left, right) => left.sortOrder - right.sortOrder)
  const activeDashboard = dashboardAccess.find(item => item.code === (mainModule === 'TalentAcquisition' ? talentDashboardAccess.code : isExcelDashboard ? excelDashboardAccess.code : dashboardView)) ?? dashboardAccess[0] ?? { code: 'profile', name: 'My Profile', route: '/profile', description: '', sortOrder: 0 }
  const dashboardMenu: MenuProps = {
    items: dashboardAccess.map(item => ({ key: item.code, label: <div className="dashboard-switch-item"><strong>{item.name}</strong><small>{item.description}</small></div> })),
    selectedKeys: [activeDashboard.code],
    onClick: ({ key }) => {
      const item = dashboardAccess.find(option => option.code === key)
      if (!item) return
      setShowMyTasks(false)
      setMainModule(item.code === talentDashboardAccess.code ? 'TalentAcquisition' : 'Dashboard')
      navigate(item.route || '/dashboard')
    }
  }
  const pageTitle = isProfile ? 'My Profile' : showMyTasks ? 'My Tasks' : mainModule === 'Dashboard' ? activeDashboard.name : mainModule === 'Settings' ? settingsSection === 'TalentAcquisition' ? talentAcquisitionSettings.find(item => item.key === talentSettingsTab)!.label : settingsSection === 'LeaveAttendance' ? leaveAttendanceTab : tab : mainModule === 'LeaveAttendance' ? 'Attendance Review' : mainModule === 'Employees' ? employeeTab : mainModule === 'TalentAcquisition' ? recruitmentNavigationLabel(recruitmentView, recruitmentNavQuery) : mainModule === 'Security' ? securityAppsTab ?? securityAppSettingsTab ?? securityTab : mainModule === 'Reports' ? reportingReport.name : mainModule === 'Workflows' ? workflowTab : isPayHistory ? 'Pay History' : mainModule === 'Payroll' ? payrollTab : 'Pay Run'
  const breadcrumbItems = isProfile
    ? [{ title: 'Account' }, { title: pageTitle }]
    : mainModule === 'Settings' && settingsSection === 'TalentAcquisition'
      ? [{ title: 'Settings' }, { title: 'Talent Acquisition' }, { title: pageTitle }]
    : mainModule === 'Reports'
      ? [{ title: activeModule.label }, { title: reportingTab }, { title: pageTitle }]
      : mainModule === 'Security' && securityAppsTab
      ? [{ title: activeModule.label }, { title: 'Integrations' }, { title: pageTitle }]
      : mainModule === 'Security' && securityAppSettingsTab
      ? [{ title: activeModule.label }, { title: 'App Settings' }, { title: pageTitle }]
      : mainModule === 'Settings' && integrationMenus.includes(tab)
      ? [{ title: activeModule.label }, { title: 'Integrations' }, { title: pageTitle }]
    : [{ title: activeModule.label }, { title: pageTitle }]
  const pageDescription = isProfile
    ? surfaceDescriptions['My Profile']
    : showMyTasks
      ? surfaceDescriptions['My Tasks']
      : mainModule === 'Dashboard'
        ? activeDashboard.description
        : mainModule === 'Reports'
          ? reportingReport.code ? `Refine client and period filters, review ${reportingReport.name.toLowerCase()} data and export the current view.` : 'This report is configured and will become available when its source module is enabled.'
          : mainModule === 'TalentAcquisition'
            ? recruitmentDescriptions[pageTitle] ?? activeModule.description
            : surfaceDescriptions[pageTitle] ?? activeModule.description
  const pageIconName: IconName = isProfile ? 'user' : showMyTasks ? 'tasks' : activeModule.icon
  const userInitials = (currentUser?.displayName || 'User').split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()
  const accountMenu: MenuProps = {
    items: [
      { key: 'account-info', disabled: true, label: <div className="account-menu-card"><strong>{currentUser?.displayName}</strong><small>{currentUser?.email}</small><span>{currentUser?.roles.join(', ')}</span></div> },
      { key: 'profile', icon: <UserOutlined />, label: 'My Profile & Documents' },
      { type: 'divider' },
      { key: 'logout', danger: true, icon: <LogoutOutlined />, label: 'Logout' }
    ],
    onClick: ({ key }) => {
      if (key === 'profile') navigate('/profile')
      if (key === 'logout') void session?.logout()
    }
  }

  useEffect(() => {
    const query = window.matchMedia(compactSidebarQuery)
    const syncShell = () => {
      setMobileShell(query.matches)
      setNavOpen(!query.matches)
    }
    syncShell()
    query.addEventListener('change', syncShell)
    return () => query.removeEventListener('change', syncShell)
  }, [])

  useEffect(() => {
    document.documentElement.classList.add('portal-shell-mounted')
    document.body.classList.add('portal-shell-mounted')
    return () => {
      document.documentElement.classList.remove('portal-shell-mounted')
      document.body.classList.remove('portal-shell-mounted')
    }
  }, [])

  useEffect(() => {
    void getOrganization(org0).then(organization => setShellOrg({ ...org0, ...organization }))
    const syncOrganization = (event: Event) => {
      const detail = (event as CustomEvent<Org>).detail
      if (detail) setShellOrg({ ...org0, ...detail })
    }
    window.addEventListener('organization-updated', syncOrganization)
    return () => window.removeEventListener('organization-updated', syncOrganization)
  }, [])

  useEffect(() => {
    document.body.classList.toggle('client-scoped-session', clientScopedAdmin)
    return () => document.body.classList.remove('client-scoped-session')
  }, [clientScopedAdmin])

  useEffect(() => {
    if (!clientScopedAdmin || !currentUser?.clientId) {
      setScopedClient(null)
      return
    }
    const clientId = currentUser.clientId
    let active = true
    void getClients().then(rows => {
      if (!active) return
      setScopedClient(rows.find(row => row.id === clientId) ?? { id: clientId, name: `Client #${clientId}`, code: '', subdomain: '', contactPerson: '', email: '', phone: '', address: '', logoDataUrl: '', payScheduleJson: '{}', isActive: true })
    })
    return () => { active = false }
  }, [clientScopedAdmin, currentUser?.clientId])

  useEffect(() => {
    const clearCollapsedSidebarFocus = (event: PointerEvent) => {
      if (navOpen) return
      const sidebar = sidebarRef.current
      if (!sidebar || sidebar.contains(event.target as Node)) return
      setCollapsedFlyout(null)
      const activeElement = document.activeElement
      if (activeElement instanceof HTMLElement && sidebar.contains(activeElement)) activeElement.blur()
    }

    document.addEventListener('pointerdown', clearCollapsedSidebarFocus, true)
    return () => document.removeEventListener('pointerdown', clearCollapsedSidebarFocus, true)
  }, [navOpen])

  useEffect(() => {
    const parts = routeLocation.pathname.split('/').filter(Boolean)
    const tabSlug = parts.at(-1)
    // Visibility shapes entry points only; legitimate feature/dependency links
    // continue using the existing permission checks below.
    if (hiddenNavigationKey && (!parts.length || parts[0] === 'dashboard' && parts.length === 1 && !navigationVisible('/dashboard'))) {
      const requestedModule = new URLSearchParams(routeLocation.search).get('workspace')
      const startModule = modules.find(module => module.code === requestedModule)?.code
      navigate((startModule ? firstVisibleDestination(startModule) : undefined) || firstVisibleDestination() || '/profile', { replace: true })
      return
    }
    if (parts[0] === 'dashboard' && parts[1] === 'excel-payslips' && !excelAdminAccess) { navigate('/dashboard', { replace: true }); return }

    if (parts[0] === 'tasks') {
      setShowMyTasks(true)
      setMainModule('Dashboard')
      return
    }

    setShowMyTasks(false)
    if (parts[0] === 'pay-runs') {
      setMainModule('Payroll')
      return
    }
    if (parts[0] === 'payroll') {
      const nextTab: PayrollTab = parts[1] === 'adjustments' ? 'Adjustments' : parts[1] === 'off-cycle' ? 'Off-cycle Run' : parts[1] === 'tax-profile' ? 'Employee Tax Profile' : parts[1] === 'travel-advances' ? 'Travel Advances' : 'Regular Run'
      setPayrollTab(nextTab)
      localStorage.setItem('payroll.payrollTab', nextTab)
      setMainModule('Payroll')
      return
    }
    if (parts[0] === 'attendance') {
      setMainModule('LeaveAttendance')
      return
    }
    if (parts[0] === 'employees') {
      if (parts[1] === 'communications' && !canViewEmployeeCommunication) {
        navigate('/employees/master', { replace: true })
        return
      }
      setEmployeeTab(parts[1] === 'org-structure' ? 'Org Structure' : parts[1] === 'communications' ? 'Employee Communication' : 'Employee Master')
      setMainModule('Employees')
      return
    }
    if (parts[0] === 'recruitment') {
      if (!canUseModule('TalentAcquisition')) {
        navigate('/dashboard', { replace: true })
        return
      }
      setMainModule('TalentAcquisition')
      return
    }
    if (parts[0] === 'security') {
      if (parts[1] === 'apps') {
        if (!canManageApps) { navigate('/dashboard', { replace: true }); return }
        if (!parts[2]) { navigate('/security/apps/notifications', { replace: true }); return }
        setIntegrationsOpen(true)
        setMainModule('Security')
        return
      }
      if (!canManageSecurity) { navigate(canManageApps ? '/security/apps/notifications' : '/dashboard', { replace: true }); return }
      if (parts[1] === 'app-settings') {
        if (clientScopedAdmin) {
          navigate('/security/users', { replace: true })
          return
        }
        if (parts[2] === 'engine-monitor' && !isSuperAdmin) {
          navigate('/security/app-settings/ess-settings', { replace: true })
          return
        }
        setSecurityAppSettingsOpen(true)
        setMainModule('Security')
        return
      }
      const nextTab = fromSlug(securityMenus, tabSlug, 'Users')
      if (nextTab === 'Audit' && !grantedPermissions.has('audit.view')) {
        navigate('/security/users', { replace: true })
        return
      }
      setSecurityTab(nextTab)
      localStorage.setItem('payroll.securityTab', nextTab)
      setMainModule('Security')
      return
    }
    if (parts[0] === 'reports') {
      const requestedTab = fromSlug(reportingMenus, tabSlug, 'Payroll Reports')
      const reportSlug = new URLSearchParams(routeLocation.search).get('report') || ''
      const explicitReport = reportSlug ? authorizedReportItems(requestedTab).find(report => slug(report.name) === reportSlug || report.code === reportSlug) : undefined
      const nextTab = explicitReport || permittedReportItems(requestedTab).length ? requestedTab : reportingMenus.find(menu => permittedReportItems(menu).length)
      if (!nextTab) { navigate(hiddenNavigationKey ? firstVisibleDestination() || '/profile' : '/dashboard', { replace: true }); return }
      const reports = permittedReportItems(nextTab)
      const nextReport = explicitReport ?? reports[0]
      setReportingTab(nextTab)
      setReportingReport(nextReport)
      localStorage.setItem('payroll.reportingTab', nextTab)
      setMainModule('Reports')
      return
    }
    if (parts[0] === 'workflows') {
      if (!canUseModule('Workflows')) {
        navigate('/dashboard', { replace: true })
        return
      }
      const nextTab = hasAnyPermission('workflow.manage') ? fromSlug(workflowMenus, tabSlug, 'Workflow Setup') : 'API Catalog'
      setWorkflowTab(nextTab)
      localStorage.setItem('payroll.workflowTab', nextTab)
      setMainModule('Workflows')
      return
    }
    if (parts[0] === 'recruitment' && parts[1] === 'job-descriptions') {
      navigate(`/recruitment/requisitions${routeLocation.search}`, { replace: true })
      return
    }
    if (parts[0] === 'settings') {
      if (billingOnly && parts[1] !== 'client-billing-configuration') { navigate('/settings/client-billing-configuration', { replace: true }); return }
      if (integrationMenus.some(item => slug(item) === parts[1])) {
        navigate(canManageApps ? `/security/apps/${parts[1]}${routeLocation.search}` : '/dashboard', { replace: true })
        return
      }
      if (clientScopedAdmin) {
        const clientAllowed = parts[1] === 'salary-templates' || parts[1] === 'payslip-templates' || parts[1] === 'leave-attendance' || parts[1] === 'work-locations'
        if (!clientAllowed) {
          navigate('/settings/salary-templates', { replace: true })
          return
        }
      }
      if (parts[1] === 'recruitment-administration') {
        const legacy = parts[2] || ''
        const section: TalentAcquisitionSetting = legacy === 'ats' ? 'ats' : legacy === 'forms' ? 'forms' : legacy === 'templates' ? 'templates' : ['pipelines', 'sla', 'checklist'].includes(legacy) ? 'pipelines' : 'general'
        navigate(talentAcquisitionSettingsPath(section, Number(new URLSearchParams(routeLocation.search).get('clientId') || 0)), { replace: true })
        return
      }
      if (parts[1] === 'ess-settings') {
        navigate('/security/app-settings/ess-settings', { replace: true })
        return
      }
      if (parts[1] === 'talent-acquisition') {
        setSettingsSection('TalentAcquisition')
        setTalentSettingsTab(talentAcquisitionSetting(parts[2]))
        setTalentSettingsOpen(true)
        setMainModule('Settings')
        return
      }
      if (parts[1] === 'leave-attendance') {
        const nextTab = fromSlug(leaveAttendanceMenus, parts[2], 'Attendance Policies')
        setSettingsSection('LeaveAttendance')
        setPayrollSetupOpen(false)
        setLeaveAttendanceOpen(true)
        setLeaveAttendanceTab(nextTab)
        localStorage.setItem('payroll.leaveAttendanceTab', nextTab)
      } else {
        const nextTab = fromSlug(settingsMenus, tabSlug, 'Organization')
        const allowedTab = nextTab === 'Statutory Setup' && !canManageStatutory ? 'Organization' : nextTab
        setSettingsSection('General')
        setActiveTab(allowedTab)
        setLeaveAttendanceOpen(false)
        setPayrollSetupOpen(allPayrollSetupMenus.includes(allowedTab))
        setIntegrationsOpen(integrationMenus.includes(allowedTab))
        localStorage.setItem('payroll.tab', allowedTab)
      }
      setMainModule('Settings')
      return
    }
    setMainModule('Dashboard')
  }, [canManageStatutory, canViewEmployeeCommunication, clientScopedAdmin, isSuperAdmin, excelAdminAccess, permissionsKey, hiddenNavigationKey, navigate, routeLocation.pathname, routeLocation.search])

  useEffect(() => {
    if (!navOpen) return
    const frame = window.requestAnimationFrame(() => {
      const nav = sidebarRef.current?.querySelector<HTMLElement>('nav')
      const activeDestination = nav?.querySelector<HTMLElement>('a.active, .ant-menu-item-selected')
      if (!nav || !activeDestination) return
      const navRect = nav.getBoundingClientRect()
      const activeRect = activeDestination.getBoundingClientRect()
      if (activeRect.top < navRect.top + 8) nav.scrollTop -= navRect.top + 8 - activeRect.top
      if (activeRect.bottom > navRect.bottom - 8) nav.scrollTop += activeRect.bottom - navRect.bottom + 8
    })
    return () => window.cancelAnimationFrame(frame)
  }, [integrationsOpen, leaveAttendanceOpen, navOpen, payrollSetupOpen, reportingTab, routeLocation.pathname, routeLocation.search, securityAppSettingsOpen])

  const navigateFromMenu = (action: () => void) => {
    action()
    setCollapsedFlyout(null)
    if (mobileShell) setNavOpen(false)
  }

  const menuLink = (to: string, label: string, active: boolean, action: () => void, detail?: string, icon?: IconName | null) =>
    navigationVisible(to) ? <Link {...navAttrs(label)} className={active ? 'active' : ''} to={to} onClick={event => {
      if (menuClickIsNewTabIntent(event)) return
      navigateFromMenu(action)
    }}>{menuContent(label, detail, icon === undefined ? menuIcon(label) : icon)}</Link> : null

  const toggleNavGroup = (key: string, action: () => void) => {
    if (!navOpen) {
      action()
      setCollapsedFlyout(current => current === key ? null : key)
      return
    }
    action()
  }

  const openTasks = () => { setShowMyTasks(true); navigate('/tasks') }
  const setTab = (nextTab: SettingsTab) => { setShowMyTasks(false); setSettingsSection('General'); localStorage.setItem('payroll.module', 'Settings'); localStorage.setItem('payroll.tab', nextTab); setActiveTab(nextTab); navigate(`/settings/${slug(nextTab)}`) }
  const setModule = (nextModule: ModuleCode) => { setShowMyTasks(false); localStorage.setItem('payroll.module', nextModule); setMainModule(nextModule); navigate(hiddenNavigationKey ? firstVisibleDestination(nextModule) || '/profile' : nextModule === 'Security' && !canManageSecurity ? '/security/apps/notifications' : modulePaths[nextModule]) }
  const setPayrollModuleTab = (nextTab: PayrollTab) => { localStorage.setItem('payroll.payrollTab', nextTab); setPayrollTab(nextTab); setShowMyTasks(false); setMainModule('Payroll'); navigate(nextTab === 'Adjustments' ? '/payroll/adjustments' : nextTab === 'Off-cycle Run' ? '/payroll/off-cycle' : nextTab === 'Employee Tax Profile' ? '/payroll/tax-profile' : nextTab === 'Travel Advances' ? '/payroll/travel-advances' : '/payroll/regular') }
  const setEmployeeModuleTab = (nextTab: EmployeeTab) => { setEmployeeTab(nextTab); setShowMyTasks(false); setMainModule('Employees'); navigate(nextTab === 'Org Structure' ? '/employees/org-structure' : nextTab === 'Employee Communication' ? '/employees/communications' : '/employees/master') }
  const setRecruitmentModuleView = (nextView: RecruitmentPageView, query = '') => { setShowMyTasks(false); setMainModule('TalentAcquisition'); localStorage.setItem('payroll.module', 'TalentAcquisition'); const params = new URLSearchParams(query); const client = recruitmentQuery.get('clientId'); if (client) params.set('clientId', client); navigate(`/recruitment/${slug(nextView)}${params.size ? '?' + params.toString() : ''}`) }
  const setPayHistory = () => { setShowMyTasks(false); localStorage.setItem('payroll.module', 'Payroll'); setMainModule('Payroll'); navigate('/pay-runs/history') }
  const setSecurityModuleTab = (nextTab: SecurityTab) => { localStorage.setItem('payroll.securityTab', nextTab); setSecurityTab(nextTab); setShowMyTasks(false); setMainModule('Security'); navigate(`/security/${slug(nextTab)}`) }
  const setSecurityAppSettingsTab = (nextTab: AppSettingsTab) => { setSecurityAppSettingsOpen(true); setShowMyTasks(false); setMainModule('Security'); navigate(`/security/app-settings/${slug(nextTab)}`) }
  const setLeaveAttendanceSettingsTab = (nextTab: LeaveAttendanceMenu) => { setShowMyTasks(false); setSettingsSection('LeaveAttendance'); localStorage.setItem('payroll.module', 'Settings'); localStorage.setItem('payroll.leaveAttendanceTab', nextTab); setLeaveAttendanceTab(nextTab); setMainModule('Settings'); navigate(`/settings/leave-attendance/${slug(nextTab)}`) }
  const setReportingModuleTab = (nextTab: ReportingMenu) => { const first = permittedReportItems(nextTab)[0]; if (!first) return; localStorage.setItem('payroll.reportingTab', nextTab); setReportingTab(nextTab); setReportingReport(first); setShowMyTasks(false); setMainModule('Reports'); navigate(`/reports/${slug(nextTab)}`) }
  const setReportingReportTab = (nextTab: ReportingMenu, report: ReportDefinition) => { localStorage.setItem('payroll.reportingTab', nextTab); setReportingTab(nextTab); setReportingReport(report); setShowMyTasks(false); setMainModule('Reports'); navigate(`/reports/${slug(nextTab)}?report=${slug(report.name)}`) }
  const setWorkflowModuleTab = (nextTab: WorkflowMenu) => { localStorage.setItem('payroll.workflowTab', nextTab); setWorkflowTab(nextTab); setShowMyTasks(false); setMainModule('Workflows'); navigate(`/workflows/${slug(nextTab)}`) }
  const renderContextMenu = () => {
    const tasks = menuLink('/tasks', 'My Tasks', showMyTasks, openTasks, 'Approvals')
    if (mainModule === 'Dashboard') return <>
      {menuLink('/dashboard', 'Dashboard', !showMyTasks, () => setModule('Dashboard'), 'Overview')}
      {tasks}
    </>
    if (mainModule === 'Settings') {
      if (billingOnly) return menuLink('/settings/client-billing-configuration', 'Client Billing Configuration', true, () => setTab('Client Billing Configuration'), 'Billing')
      const settingsGroup = (label: string, key: string, icon: IconName, open: boolean, active: boolean, toggle: () => void, children: React.ReactNode) => {
        const groupId = key === 'settings-talent-acquisition' ? 'group:settings:talent-acquisition' : key === 'settings-leave-attendance' ? 'group:settings:leave-attendance' : 'group:settings:payroll-setup'
        const paths = key === 'settings-talent-acquisition' ? talentAcquisitionSettings.map(item => talentAcquisitionSettingsPath(item.key)) : key === 'settings-leave-attendance' ? leaveAttendanceMenus.map(item => `/settings/leave-attendance/${slug(item)}`) : payrollSetupMenus.map(item => `/settings/${slug(item)}`)
        if (!navigationVisible(groupId) || !paths.some(navigationVisible)) return null
        const expanded = navOpen ? open : collapsedFlyout === key
        return <div className={`settings-nav-group flyout-align-end ${expanded ? 'expanded' : ''} ${collapsedFlyout === key ? 'flyout-open' : ''}`}>
          <button {...navAttrs(label)} type="button" className={active ? 'active' : ''} aria-expanded={expanded}
            onClick={() => toggleNavGroup(key, toggle)}>
            {menuLabel(label, icon)}<DownOutlined aria-hidden="true" className="nav-group-chevron" />
          </button>
          {expanded && <div className="settings-nav-submenu">{children}</div>}
        </div>
      }
      const attendanceGroup = settingsGroup('Leave & Attendance', 'settings-leave-attendance', 'calendar', leaveAttendanceOpen, settingsSection === 'LeaveAttendance',
        () => { setPayrollSetupOpen(false); setIntegrationsOpen(false); setLeaveAttendanceOpen(open => !navOpen || !open) },
        leaveAttendanceMenus.map(item => <Fragment key={item}>{menuLink(`/settings/leave-attendance/${slug(item)}`, item, settingsSection === 'LeaveAttendance' && leaveAttendanceTab === item, () => setLeaveAttendanceSettingsTab(item), undefined, leaveAttendanceIcons[item])}</Fragment>))
      if (clientScopedAdmin) return <>
        {tasks}
        {menuLink('/settings/client-config-check', 'Client Config Check', settingsSection === 'General' && tab === 'Client Config Check', () => setTab('Client Config Check'), 'Readiness', 'shield')}
        {menuLink('/settings/salary-templates', 'Salary Templates', settingsSection === 'General' && tab === 'Salary Templates', () => setTab('Salary Templates'), 'Client-wise', 'template')}
        {menuLink('/settings/payslip-templates', 'Payslip Templates', settingsSection === 'General' && tab === 'Payslip Templates', () => setTab('Payslip Templates'), 'Client-wise', 'payslip')}
        {menuLink('/settings/work-locations', 'Work Locations', settingsSection === 'General' && tab === 'Work Locations', () => setTab('Work Locations'), undefined, 'location')}
        {attendanceGroup}
      </>
      const generalSettings = settingsMenus.filter(item => !allPayrollSetupMenus.includes(item) && !integrationMenus.includes(item))
      const payrollSetupActive = payrollSetupMenus.includes(tab)
      return <>
        {tasks}
        {generalSettings.map(item => <Fragment key={item}>{menuLink(`/settings/${slug(item)}`, item, settingsSection === 'General' && tab === item, () => setTab(item), undefined, generalSettingsIcons[item])}</Fragment>)}
        {settingsGroup('Payroll Setup', 'settings-payroll', 'payruns', payrollSetupOpen, settingsSection === 'General' && payrollSetupActive,
          () => { setLeaveAttendanceOpen(false); setIntegrationsOpen(false); setPayrollSetupOpen(open => !navOpen || !open) },
          payrollSetupMenus.map(item => <Fragment key={item}>{menuLink(`/settings/${slug(item)}`, item, settingsSection === 'General' && tab === item, () => setTab(item), item === 'Salary Templates' ? 'Client-wise' : undefined, payrollSetupIcons[item])}</Fragment>))}
        {canManageApps && settingsGroup('Talent Acquisition', 'settings-talent-acquisition', 'job', talentSettingsOpen, settingsSection === 'TalentAcquisition',
          () => { setPayrollSetupOpen(false); setLeaveAttendanceOpen(false); setTalentSettingsOpen(open => !navOpen || !open) },
          talentAcquisitionSettings.map(item => <Fragment key={item.key}>{menuLink(talentAcquisitionSettingsPath(item.key), item.label, settingsSection === 'TalentAcquisition' && talentSettingsTab === item.key, () => navigate(talentAcquisitionSettingsPath(item.key, Number(new URLSearchParams(routeLocation.search).get('clientId') || 0))))}</Fragment>))}
        {attendanceGroup}
      </>
    }
    if (mainModule === 'Payroll') return <>
      {tasks}
      {menuLink('/payroll/adjustments', 'Adjustments', !isPayHistory && payrollTab === 'Adjustments', () => setPayrollModuleTab('Adjustments'), 'Variable pay')}
      {navigationVisible('group:payroll:pay-run') && ['/payroll/regular', '/payroll/off-cycle'].some(navigationVisible) && <div className={`settings-nav-group expanded ${collapsedFlyout === 'payroll-run' ? 'flyout-open' : ''}`}><button {...navAttrs('Pay Run')} className={!isPayHistory && ['Regular Run', 'Off-cycle Run'].includes(payrollTab) ? 'active' : ''} type="button" onClick={() => toggleNavGroup('payroll-run', () => undefined)}>{menuLabel('Pay Run', null)}</button><div className="settings-nav-submenu">{menuLink('/payroll/regular', 'Regular Run', !isPayHistory && payrollTab === 'Regular Run', () => setPayrollModuleTab('Regular Run'), undefined, 'run')}{menuLink('/payroll/off-cycle', 'Off-cycle Run', !isPayHistory && payrollTab === 'Off-cycle Run', () => setPayrollModuleTab('Off-cycle Run'), undefined, 'offcycle')}</div></div>}
      {hasAnyPermission('employees.view', 'employees.manage') && menuLink('/payroll/tax-profile', 'Employee Tax Profile', !isPayHistory && payrollTab === 'Employee Tax Profile', () => setPayrollModuleTab('Employee Tax Profile'), 'TDS profile')}
      {menuLink('/payroll/travel-advances', 'Travel Advances', !isPayHistory && payrollTab === 'Travel Advances', () => setPayrollModuleTab('Travel Advances'), 'Pay & settle')}
      {menuLink('/pay-runs/history', 'Pay History', isPayHistory, setPayHistory)}
    </>
    if (mainModule === 'LeaveAttendance') return <>{tasks}{menuLink('/attendance', 'Attendance Review', true, () => setModule('LeaveAttendance'), 'Pre-payroll')}</>
    if (mainModule === 'Employees') return <>{tasks}{menuLink('/employees/master', 'Employee Master', employeeTab === 'Employee Master', () => setEmployeeModuleTab('Employee Master'), 'Core HR', employeeMenuIcons['Employee Master'])}{canViewEmployeeCommunication && menuLink('/employees/communications', 'Employee Communication', employeeTab === 'Employee Communication', () => setEmployeeModuleTab('Employee Communication'), 'Engage', employeeMenuIcons['Employee Communication'])}{menuLink('/employees/org-structure', 'Org Structure', employeeTab === 'Org Structure', () => setEmployeeModuleTab('Org Structure'), 'Hierarchy', employeeMenuIcons['Org Structure'])}</>
    if (mainModule === 'TalentAcquisition') return <>
      {tasks}
      <Menu
        className="recruitment-nav-menu"
        mode="inline"
        inlineIndent={10}
        selectedKeys={[slug(recruitmentNavigationView(recruitmentView)) + (recruitmentNavQuery ? '?' + recruitmentNavQuery : '')]}
        defaultOpenKeys={[...recruitmentNavigation.map(group => `recruitment-${group.key}`), 'recruitment-hiring-requests', 'recruitment-candidates', 'recruitment-talent-pool', 'recruitment-global-talent-pool', 'recruitment-interviews-offers', 'recruitment-mom-negotiation']}
        items={interviewOnly ? navigationVisible('/recruitment/interviews') ? [{ key: slug('Interviews'), label: menuLabel('Interview Tracker', 'onboarding') }] : [] : recruitmentMenuItems(recruitmentNavigation)}
        onClick={({ key }) => {
          const next = recruitmentNavigationLeaves.find(item => recruitmentNavKey(item) === key)
          if (next) navigateFromMenu(() => setRecruitmentModuleView(next.view, next.query))
        }}
      />
    </>
    if (mainModule === 'Security') {
      const integrationsExpanded = navOpen ? integrationsOpen : collapsedFlyout === 'security-apps'
      const appSettingsExpanded = navOpen ? securityAppSettingsOpen : collapsedFlyout === 'security-app-settings'
      return <>
        {tasks}
        {canManageSecurity && securityMenus.filter(item => item !== 'Audit' || grantedPermissions.has('audit.view')).map(item => <Fragment key={item}>{menuLink(`/security/${slug(item)}`, item, !securityAppsTab && !securityAppSettingsTab && securityTab === item, () => setSecurityModuleTab(item), undefined, securityMenuIcons[item])}</Fragment>)}
        {canManageApps && navigationVisible('group:security:integrations') && integrationMenus.some(item => navigationVisible(`/security/apps/${slug(item)}`)) && <div className={`settings-nav-group flyout-align-end ${integrationsExpanded ? 'expanded' : ''} ${collapsedFlyout === 'security-apps' ? 'flyout-open' : ''}`}>
          <button {...navAttrs('Integrations')} className={securityAppsTab ? 'active' : ''} type="button" aria-expanded={integrationsExpanded} onClick={() => toggleNavGroup('security-apps', () => setIntegrationsOpen(open => navOpen ? !open : true))}>{menuLabel('Integrations', 'api')}<DownOutlined aria-hidden="true" className="nav-group-chevron" /></button>
          {integrationsExpanded && <div className="settings-nav-submenu">{integrationMenus.map(item => <Fragment key={item}>{menuLink(`/security/apps/${slug(item)}`, item, securityAppsTab === item, () => { setShowMyTasks(false); navigate(`/security/apps/${slug(item)}`) }, undefined, generalSettingsIcons[item])}</Fragment>)}</div>}
        </div>}
        {canManageSecurity && !clientScopedAdmin && navigationVisible('group:security:app-settings') && visibleAppSettingsMenus.some(item => navigationVisible(`/security/app-settings/${slug(item)}`)) && <div className={`settings-nav-group flyout-align-end ${appSettingsExpanded ? 'expanded' : ''} ${collapsedFlyout === 'security-app-settings' ? 'flyout-open' : ''}`}>
          <button {...navAttrs('App Settings')} className={securityAppSettingsTab ? 'active' : ''} type="button" aria-expanded={appSettingsExpanded} onClick={() => toggleNavGroup('security-app-settings', () => setSecurityAppSettingsOpen(open => navOpen ? !open : true))}>{menuLabel('App Settings', 'settings')}<DownOutlined aria-hidden="true" className="nav-group-chevron" /></button>
          {appSettingsExpanded && <div className="settings-nav-submenu">{visibleAppSettingsMenus.map(item => <Fragment key={item}>{menuLink(`/security/app-settings/${slug(item)}`, item, securityAppSettingsTab === item, () => setSecurityAppSettingsTab(item), undefined, appSettingsIcons[item])}</Fragment>)}</div>}
        </div>}
      </>
    }
    if (mainModule === 'Reports') return <>{tasks}{reportingMenus.filter(item => permittedReportItems(item).length > 0).map(item => {
      const expanded = reportingTab === item
      return <div className={`report-nav-group ${['Leave Reports', 'Tax Reports'].includes(item) ? 'flyout-align-end' : ''} ${expanded ? 'expanded' : ''} ${collapsedFlyout === `reports-${slug(item)}` ? 'flyout-open' : ''}`} key={item}>
        <button {...navAttrs(item)} className={expanded ? 'active' : ''} type="button" aria-expanded={navOpen ? expanded : collapsedFlyout === `reports-${slug(item)}`} onClick={() => toggleNavGroup(`reports-${slug(item)}`, () => setReportingModuleTab(item))}>{menuLabel(item, null)}<DownOutlined aria-hidden="true" className="nav-group-chevron" /></button>
        {expanded && <div className="report-nav-submenu">{permittedReportItems(item).map(report => <Fragment key={report.name}>{menuLink(`/reports/${slug(item)}?report=${slug(report.name)}`, report.name, reportingReport.name === report.name, () => setReportingReportTab(item, report), undefined, null)}</Fragment>)}</div>}
      </div>
    })}</>
    if (mainModule === 'Workflows') return workflowMenus.filter(item => hasAnyPermission('workflow.manage') || item === 'API Catalog').map(item => <Fragment key={item}>{menuLink(`/workflows/${slug(item)}`, item, workflowTab === item, () => setWorkflowModuleTab(item), undefined, workflowMenuIcons[item])}</Fragment>)
    return menuLink('/employees/master', 'Employee Master', true, () => setModule('Employees'), 'Core HR')
  }
  const renderPage = () => {
    if (isProfile && currentUser) return <MyProfilePage user={currentUser} />
    if (hiddenNavigationKey && (!routeParts.length || routeLocation.pathname === '/dashboard' && !navigationVisible('/dashboard'))) return <div className="card" role="status">Opening your workspace...</div>
    if (showMyTasks) return <WorkflowTasks />
    if (!canUseModule(mainModule)) return <DashboardPage view={dashboardView} />
    if (mainModule === 'Dashboard') return isExcelDashboard ? <ExcelPayslipDashboard /> : <DashboardPage view={dashboardView} />
    if (mainModule === 'Security' && securityAppsTab) return canManageApps ? securityAppsTab === 'AI Integration' ? <AiIntegrationSettings /> : securityAppsTab === 'Attendance API Integrator' ? <AttendanceApiIntegrator /> : <NotificationSettings /> : <DashboardPage view={dashboardView} />
    if (mainModule === 'Security' && !canManageSecurity) return <DashboardPage view={dashboardView} />
    if (mainModule === 'Security') return clientScopedAdmin
      ? <SecurityPanel initialTab={securityTab === 'Audit' ? 'Users' : securityTab} />
      : securityAppSettingsTab === 'ESS Settings' ? <EssSettings /> : securityAppSettingsTab === 'Storage Servers' ? <AttachmentSettings mode="storage" /> : securityAppSettingsTab === 'Engine Monitor' && isSuperAdmin ? <EngineMonitoring /> : <SecurityPanel initialTab={securityTab} />
    if (mainModule === 'LeaveAttendance') return <PayrollAttendancePage />
    if (mainModule === 'Payroll') return isPayHistory ? <PayHistoryPage /> : payrollTab === 'Employee Tax Profile' ? hasAnyPermission('employees.view', 'employees.manage') ? <EmployeeTaxProfileManager /> : <div className="card">Employee tax profile access is not assigned to this login.</div> : payrollTab === 'Travel Advances' ? <TravelAdvancesPage /> : <PayrollPage key={payrollTab} mode={payrollTab === 'Adjustments' ? 'adjustments' : 'payrun'} runType={payrollTab === 'Off-cycle Run' ? 'Off-cycle Run' : 'Regular Run'} />
    if (mainModule === 'Employees') return employeeTab === 'Employee Communication' ? <EmployeeCommunicationPage /> : <EmployeePage view={(employeeTab === 'Org Structure' ? 'org' : 'master') as EmployeePageView} />
    if (mainModule === 'TalentAcquisition') return <RecruitmentPage view={interviewOnly ? 'Interviews' : recruitmentView} onRequestNavigationChange={setRequestNavigation} />
    if (mainModule === 'Reports') return <ReportingPage activeMenu={reportingTab} activeReport={reportingReport} />
    if (mainModule === 'Workflows') return <WorkflowPage activeMenu={hasAnyPermission('workflow.manage') ? workflowTab : 'API Catalog'} />
    if (billingOnly) return <SettingsPage tab="Client Billing Configuration" onMessage={() => undefined} />
    if (settingsSection === 'TalentAcquisition') return <TalentAcquisitionSettingsPage section={talentSettingsTab} />
    return settingsSection === 'LeaveAttendance'
      ? <LeaveAttendancePage activeMenu={leaveAttendanceTab} onSelectMenu={setLeaveAttendanceSettingsTab} />
      : tab === 'Client Config Check'
        ? <ClientConfigCheck />
        : <SettingsPage tab={clientScopedAdmin && !['Client Config Check', 'Salary Templates', 'Payslip Templates', 'Work Locations'].includes(tab) ? 'Salary Templates' : tab} onMessage={() => undefined} />
  }

  const clientScopeControl = selectedClientAccess
    ? mainModule === 'TalentAcquisition' && recruitmentView === 'Offers & Pre-Onboarding'
      ? <RecruitmentOfferClientSelect aria-label="Assigned client" allowClear={false} style={{ width: 280, maxWidth: '100%' }} value={session?.activeClientId || undefined} placeholder="Select assigned client" loading={assignedClientLoading} disabled={!assignedClientOptions.length} options={assignedClientOptions.map(clientChoice)} onChange={value => { if (value && !session?.selectClient(value)) void message.info('Wait for the current save or upload to finish before switching clients.') }} />
      : <Select aria-label="Assigned client" style={{ width: 280, maxWidth: '100%' }} value={session?.activeClientId || undefined} placeholder="Select assigned client" loading={assignedClientLoading} disabled={!assignedClientOptions.length} {...clientSelectProps(assignedClientOptions.map(clientChoice))} onChange={value => { if (!session?.selectClient(value)) void message.info('Wait for the current save or upload to finish before switching clients.') }} />
    : clientScopedAdmin && scopedClient ? <span className="scoped-client-chip" data-testid="scoped-client-chip"><ClientOptionLabel choice={clientChoice(scopedClient)} selected /></span> : undefined
  const shellClassName = ['hrms-shell', navOpen ? '' : 'rail-collapsed', appDrawerOpen ? 'drawer-open' : '', mobileShell && navOpen ? 'mobile-nav-open' : ''].filter(Boolean).join(' ')

  return <AgenticModeProvider><PayrollAgenticProvider enabled={!showMyTasks && !isProfile && !(mainModule === 'Settings' && settingsSection === 'TalentAcquisition') && ['Settings', 'Employees', 'LeaveAttendance', 'Payroll'].includes(mainModule)}><ClientMetadataProvider><div className={shellClassName}>
    <MailAutomationProvider enabled={!selectedClientAccess && Boolean(currentUser?.permissions.includes('settings.manage'))} />
    {mobileShell && navOpen && <button className="hrms-sidebar-scrim" type="button" aria-label="Close sidebar" onClick={() => setNavOpen(false)} />}
    <aside className="hrms-sidebar" ref={sidebarRef}>
      <div className="hrms-sidebar-head">
        <a className="hrms-brand" aria-label="Frevo One HR"><img className="product-brand-logo" src={productLogo} alt="Frevo One HR" /><img className="product-brand-mark" src={productMark} alt="Frevo One HR" /></a>
        <Button className="hrms-sidebar-toggle" type="text" title={navOpen ? 'Collapse sidebar' : 'Expand sidebar'} aria-label={navOpen ? 'Collapse sidebar' : 'Expand sidebar'} aria-expanded={navOpen} icon={navOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />} onClick={() => setNavOpen(open => !open)} />
      </div>
      <div className="hrms-sidebar-context"><i><AppIcon name={activeModule.icon} /></i><div><span>Module</span><strong>{activeModule.label}</strong></div></div>
      <nav aria-label={`${activeModule.label} navigation`}><div className="submenu context-menu">{renderContextMenu()}</div></nav>
    </aside>
    <main className="hrms-main">
      <div className="hrms-topbar">
        <div className="hrms-topbar-left">
          <Button className="hrms-mobile-nav-trigger" type="text" aria-label="Open navigation" icon={<MenuUnfoldOutlined />} onClick={() => setNavOpen(true)} />
          {(tenantBrand?.logoDataUrl || shellOrg.logoDataUrl) && <img className="topbar-org-logo" src={tenantBrand?.logoDataUrl || shellOrg.logoDataUrl} alt={`${tenantBrand?.name || shellOrg.name || 'Organization'} logo`} title={tenantBrand?.name || shellOrg.name || 'Organization'} />}
        </div>
        <div className="hrms-topbar-tools">
          <div className="hrms-topbar-primary-actions" role="group" aria-label="Workspace controls">
          <div id="workspace-client-controls" className="hrms-topbar-client-picker" data-shell-client-scope={clientScopeControl ? 'true' : 'false'}>{clientScopeControl}</div>
          <AgenticModeButton />
          {dashboardAccess.length > 1 && <Dropdown menu={dashboardMenu} trigger={['click']} placement="bottomRight">
            <button className="dashboard-switcher" type="button" aria-label="Switch dashboard" title={activeDashboard.name}>
              <AppIcon name="dashboard" />
              <span>{activeDashboard.name}</span>
              <DownOutlined />
            </button>
          </Dropdown>}
          </div>
          <div className="hrms-topbar-utilities" role="group" aria-label="Notifications and account">
          {isSuperAdmin && <FrevoPilot />}
          <ActionNotifications />
          <PayrollInactivityNotifications />
          <Tooltip title="Open app modules"><Button className="topbar-icon-btn" type="default" icon={<AppstoreOutlined />} aria-label="Open app modules" onClick={() => setAppDrawerOpen(true)} /></Tooltip>
          <Dropdown menu={accountMenu} trigger={['click']} placement="bottomRight">
            <button className="account-trigger" type="button" aria-label="Open account menu">
              <Avatar size={36} icon={!userInitials ? <UserOutlined /> : undefined}>{userInitials}</Avatar>
            </button>
          </Dropdown>
          </div>
        </div>
        <AppPageHeader workspace={!showMyTasks && !isProfile ? mainModule === 'Security' && securityAppsTab === 'Attendance API Integrator' ? 'attendance-adapters' : mainModule === 'Security' && !securityAppsTab && !securityAppSettingsTab ? 'security' : mainModule === 'Workflows' && workflowTab === 'API Catalog' ? 'workflows' : mainModule === 'Settings' && settingsSection === 'LeaveAttendance' ? 'attendance-settings' : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Statutory Setup' ? 'statutory-settings' : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Salary Templates' ? 'salary-templates' : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Payslip Templates' ? 'payslip-settings' : mainModule === 'Dashboard' ? 'dashboard' : mainModule === 'LeaveAttendance' ? 'attendance-review' : mainModule === 'Payroll' && isPayHistory ? 'pay-history' : mainModule === 'Payroll' && !isPayHistory && payrollTab === 'Regular Run' ? 'regular-payroll' : mainModule === 'Employees' && employeeTab === 'Employee Master' ? 'employees' : mainModule === 'Reports' && reportingReport.code === 'payslip-register' ? 'payslips' : mainModule === 'Reports' && reportingReport.code === 'excel-payslips' ? 'excel-payslips' : undefined : undefined} recruitment={mainModule === 'TalentAcquisition' && !showMyTasks && !isProfile} title={pageTitle} description={pageDescription} icon={<AppIcon name={pageIconName} />} breadcrumbs={breadcrumbItems} externalClientScope />
      </div>
      <div className="hrms-content">
        <div className="hrms-page-body">{renderPage()}</div>
      </div>
      <div id="workspace-page-footer" className="hrms-page-footer" />
    </main>
    {appDrawerOpen && <div className="drawer-scrim" onClick={() => setAppDrawerOpen(false)} />}
    <aside className="module-drawer" aria-hidden={!appDrawerOpen}>
      <header><div><span className="eyebrow purple">App Launcher</span><h3>Choose module</h3></div><button type="button" aria-label="Close app modules" onClick={() => setAppDrawerOpen(false)}><AppIcon name="close" /></button></header>
      {visibleModules.map(module => module.disabled ? <button className={mainModule === module.code ? 'active' : ''} type="button" disabled key={module.code}><AppIcon name={module.icon} /><strong>{module.label}</strong><small>{module.description}</small></button> : <Link className={mainModule === module.code ? 'active' : ''} to={hiddenNavigationKey ? firstVisibleDestination(module.code as ModuleCode) || '/profile' : modulePaths[module.code as ModuleCode]} onClick={event => {
        if (menuClickIsNewTabIntent(event)) return
        setModule(module.code as ModuleCode)
        setAppDrawerOpen(false)
      }} key={module.code}><AppIcon name={module.icon} /><strong>{module.label}</strong><small>{module.description}</small></Link>)}
    </aside>
  </div></ClientMetadataProvider></PayrollAgenticProvider></AgenticModeProvider>
}
