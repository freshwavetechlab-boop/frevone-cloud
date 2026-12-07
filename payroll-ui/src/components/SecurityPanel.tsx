import ViewMenu from './ViewMenu'
import { clientChoice, clientSelectProps } from './ClientOption'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Alert, Button, Card as AntCard, Checkbox as AntCheckbox, Input, Modal, Select, Space, Tag } from 'antd'
import { CopyOutlined, DownloadOutlined, ImportOutlined, KeyOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import BulkUploadPreviewModal, { emptyBulkUploadPreview, type BulkUploadPreviewState } from './BulkUploadPreviewModal'
import BulkUploadProgressModal, { type BulkUploadState, type BulkUploadSummary } from './BulkUploadProgressModal'
import { copySecurityUserRoles, deleteSecurityRole, deleteSecurityUser, loadEmployeeProvisionPreview, loadSecurityData, provisionEmployeeLogins, saveSecurityRole, saveSecurityUser, type EmployeePasswordMode } from '../services/securityService'
import type { AuditLog, AuthPermission, AuthRole, AuthUser, Client, Employee, EmployeeLoginProvisionPreview, EmployeeLoginProvisionResponse, WorkLocation } from '../types/payroll'
import { parseImportPreviewFile, validateImportPreview, type ImportPreviewData, type ImportPreviewRules } from '../utils/importPreview'
import { downloadXlsx } from '../utils/xlsx'
import DataTable from './DataTable'
import SearchSelect from './SearchSelect'
import PayrollScopeSelect from './PayrollScopeSelect'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { useSessionPreference, type RecruitmentView } from '../hooks/useRecruitmentPreferences'
import NavigationVisibilityGrid from './NavigationVisibilityGrid'
import { useAuthSession } from './AuthGate'
import { clearOnboardingSelection, createdEmployeeCredentials, readOnboardingSelection } from '../utils/employeeOnboardingSelection'
import '../SecurityAccess.css'
import '../RoleAccessSummary.css'
import './EmployeeProvisioning.css'
import './SecurityNavigationVisibility.css'
import './SecurityWorkspace.css'

const user0 = { id: 0, email: '', displayName: '', mobile: '', password: '', clientId: '', clientScopeChoice: 'All' as 'All' | 'Single' | 'Selected', assignedClientIds: [] as number[], employeeId: '', recruitmentScopeMode: 'Client' as 'Client' | 'EmployeeLocation' | 'SelectedLocations', recruitmentLocationIds: [] as number[], isActive: true, mustChangePassword: true, allowMultipleSessions: false, roles: ['mss_manager'] }
const role0 = { id: 0, code: '', name: '', description: '', permissions: [] as string[], hiddenNavigationIds: [] as string[], isSystem: false }
const userImportHeaders = ['Email', 'Display Name', 'Mobile', 'Employee Code', 'Roles', 'Temporary Password', 'Active', 'Must Change Password']
const securityTabs = ['Users', 'Roles', 'Audit'] as const

const backofficePermissionCodes = new Set([
  'security.manage', 'client.users.manage', 'client.roles.assign', 'client.settings.manage', 'settings.manage', 'employees.view', 'employees.manage',
  'employee.communication.view', 'employee.communication.send', 'payroll.run',
  'payroll.approve', 'payroll.payments', 'leave.manage', 'attendance.manage',
  'tax.statutory.manage', 'workflow.manage', 'reports.view', 'reports.payroll.view', 'reports.compliance.view', 'reports.billing.view', 'billing.manage', 'audit.view',
  'recruitment.manage', 'recruitment.position.view', 'recruitment.position.manage',
  'recruitment.assign.recruiter', 'recruitment.assign.partner', 'recruitment.publish',
  'recruitment.referral.manage', 'recruitment.work-order.view',
  'recruitment.work-order.manage', 'recruitment.hiring-case.view',
  'recruitment.hiring-case.manage', 'recruitment.sla.pause',
  'recruitment.candidate.view', 'recruitment.candidate.manage',
  'recruitment.candidate.request-profile', 'recruitment.shortlist.approve',
  'recruitment.shortlist.forward', 'recruitment.ats.review',
  'recruitment.ats.override', 'recruitment.interview.schedule',
  'recruitment.interview.panel', 'recruitment.document.view',
  'recruitment.document.manage', 'recruitment.document.sign',
  'recruitment.proposal.manage', 'recruitment.proposal.approve',
  'recruitment.offer.manage', 'recruitment.offer.issue',
  'recruitment.configuration.manage', 'attachment.config.manage',
  'attachment.employee.view', 'attachment.employee.upload',
  'attachment.employee.verify', 'attachment.recruitment.view',
  'attachment.recruitment.upload', 'attachment.recruitment.verify'
])

const capabilityPriority = [
  'security.manage', 'settings.manage', 'employees.manage', 'payroll.run',
  'payroll.approve', 'payroll.payments', 'mss.attendance.client.manage',
  'mss.attendance.manage', 'attendance.manage', 'leave.manage',
  'recruitment.manage', 'workflow.manage', 'reports.view', 'ess.self'
]

const rolePermissionCodes = (item: AuthRole) => (item.permissions || '').split(',').map(value => value.trim()).filter(Boolean)
const testIdPart = (value: string) => value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')

type RoleAccessFacts = {
  audience: string
  adminPortal: boolean
  workspace: string
  scope: string
  capabilities: string[]
  exclusions: string[]
}

const roleAccessFacts = (item: AuthRole, catalog: AuthPermission[]): RoleAccessFacts => {
  const codes = rolePermissionCodes(item)
  const granted = new Set(codes.map(code => code.toLowerCase()))
  const adminPortal = codes.some(code => backofficePermissionCodes.has(code.toLowerCase()))
  const employeeSelf = granted.has('ess.self')
  const directReportAttendance = granted.has('mss.attendance.manage')
  const clientAttendance = granted.has('mss.attendance.client.manage')
  const audience = granted.has('security.manage')
    ? 'Trusted system administrators responsible for users, roles and full HRMS administration'
    : granted.has('payroll.approve')
      ? 'Authorised payroll reviewers and approvers'
      : granted.has('payroll.run')
        ? 'Payroll processors who prepare and run payroll'
        : granted.has('employees.manage') || granted.has('leave.manage') || granted.has('attendance.manage')
          ? 'HR operations users responsible for employee, leave or attendance administration'
          : granted.has('recruitment.manage') || Array.from(granted).some(code => code.startsWith('recruitment.'))
            ? 'Talent-acquisition users responsible for the granted recruitment activities'
            : clientAttendance
              ? 'Attendance operators responsible for every active employee of one assigned client'
              : directReportAttendance
                ? 'Reporting managers who review attendance for their own direct reports'
                : employeeSelf
                  ? 'Employees accessing only their own self-service information and actions'
                  : adminPortal
                    ? 'Back-office users whose job requires the listed capabilities'
                    : codes.length
                      ? 'Business users whose job requires the listed capabilities'
                      : 'Do not assign until permissions and responsibility are defined'
  const workspaceParts = [
    employeeSelf ? 'Employee self-service' : '',
    directReportAttendance ? 'Manager attendance' : '',
    clientAttendance ? 'Client attendance' : ''
  ].filter(Boolean)
  const scopes = [
    clientAttendance ? 'Assigned client: all active employees' : '',
    directReportAttendance ? 'Direct reports only' : '',
    employeeSelf ? 'Linked employee: own data' : '',
    adminPortal ? 'Admin modules: client assignment and permission rules' : ''
  ].filter(Boolean)
  const permissionByCode = new Map(catalog.map(permission => [permission.code.toLowerCase(), permission]))
  const orderedCodes = [...capabilityPriority.filter(code => granted.has(code)), ...codes.filter(code => !capabilityPriority.includes(code.toLowerCase()))]
  const capabilities = Array.from(new Set(orderedCodes.map(code => permissionByCode.get(code.toLowerCase())?.name || code))).slice(0, 4)
  const exclusions: string[] = []
  if (!adminPortal) exclusions.push('No Admin portal access')
  if (!employeeSelf && !directReportAttendance && !clientAttendance) exclusions.push('No ESS/MSS workspace access')
  if (adminPortal && !granted.has('security.manage')) exclusions.push('Cannot manage users or roles')
  if (clientAttendance && !employeeSelf) exclusions.push('No employee self-service access')
  if (directReportAttendance && !clientAttendance) exclusions.push('No client-wide attendance scope')
  if (!codes.length) exclusions.push('No operational permissions assigned')
  return {
    audience,
    adminPortal,
    workspace: workspaceParts.length ? workspaceParts.join(' · ') : 'No',
    scope: scopes.length ? scopes.join(' · ') : 'No data scope',
    capabilities: capabilities.length ? capabilities : ['No capabilities assigned'],
    exclusions: Array.from(new Set(exclusions)).slice(0, 2)
  }
}

const RoleAccessSummary = ({ item, permissions, compact = false }: { item: AuthRole; permissions: AuthPermission[]; compact?: boolean }) => {
  const facts = roleAccessFacts(item, permissions)
  const id = testIdPart(item.code)
  if (compact) return <div className="role-access-summary role-access-compact" data-testid={`role-access-summary-${id}`}>
    <p className="role-compact-audience" data-testid={`role-audience-summary-${id}`} title={facts.audience}><strong>Best for</strong><span>{facts.audience}</span></p>
    <div className="role-compact-facts">
      <span className={facts.adminPortal ? 'admin-allowed' : 'admin-blocked'} data-testid={`role-admin-access-${id}`}><small>Admin</small><b>{facts.adminPortal ? 'Yes' : 'No'}</b></span>
      <span data-testid={`role-workspace-access-${id}`} title={facts.workspace}><small>Workspace</small><b>{facts.workspace}</b></span>
      <span className="scope" data-testid={`role-data-scope-${id}`} title={facts.scope}><small>Scope</small><b>{facts.scope}</b></span>
    </div>
    <div className="role-capability-list role-compact-capabilities" aria-label="Key capabilities">{facts.capabilities.slice(0, 2).map(capability => <em key={capability} title={capability}>{capability}</em>)}</div>
    <p className={facts.exclusions.length ? 'role-compact-exclusion' : 'role-compact-exclusion none'} data-testid={`role-exclusions-${id}`} title={facts.exclusions.join(' · ')}><strong>Limits:</strong> {facts.exclusions.length ? facts.exclusions.join(' · ') : 'No major exclusion detected'}</p>
  </div>
  return <div className={`role-access-summary ${compact ? 'compact' : ''}`} data-testid={`role-access-summary-${id}`}>
    <p className="role-audience" data-testid={`role-audience-summary-${id}`}><strong>Assign to:</strong> {facts.audience}</p>
    <div className="role-access-facts">
      <span data-testid={`role-admin-access-${id}`}><small>Admin portal</small><b className={facts.adminPortal ? 'allowed' : 'blocked'}>{facts.adminPortal ? 'Yes' : 'No'}</b></span>
      <span data-testid={`role-workspace-access-${id}`}><small>ESS / MSS</small><b>{facts.workspace}</b></span>
      <span className="scope" data-testid={`role-data-scope-${id}`}><small>Data scope</small><b>{facts.scope}</b></span>
    </div>
    <div className="role-capability-list" aria-label="Key capabilities">{facts.capabilities.map(capability => <em key={capability}>{capability}</em>)}</div>
    <p className={facts.exclusions.length ? 'role-exclusions' : 'role-exclusions none'} data-testid={`role-exclusions-${id}`}><strong>Does not include:</strong> {facts.exclusions.length ? facts.exclusions.join(' · ') : 'No major exclusion detected in current permissions'}</p>
  </div>
}

type SecurityTab = (typeof securityTabs)[number]
type SecurityUpload = { open: boolean; state: BulkUploadState; percent: number; summary: BulkUploadSummary }

const normalizeEmail = (value?: string | null) => (value || '').trim().toLowerCase()
const normalizeKey = (value: string) => value.replace(/[\s_-]/g, '').toLowerCase()
const parseFlag = (value: string | undefined, fallback: boolean) => {
  const clean = (value || '').trim().toLowerCase()
  if (!clean) return fallback
  if (['true', 'yes', 'active', '1'].includes(clean)) return true
  if (['false', 'no', 'inactive', '0'].includes(clean)) return false
  return fallback
}
const rowMap = (data: ImportPreviewData, row: string[]) => Object.fromEntries(data.headers.map((header, index) => [header, row[index]?.trim() ?? '']))
const cell = (map: Record<string, string>, name: string) => map[Object.keys(map).find(header => normalizeKey(header) === normalizeKey(name)) ?? name] || ''
const unique = (items: string[]) => Array.from(new Set(items.map(item => item.trim()).filter(Boolean)))
const InfoField = ({ label, help, children, className = '' }: { label: string; help?: string; children: ReactNode; className?: string }) => <label className={`info-field ${className}`.trim()}><span>{label}</span>{children}{help && <small>{help}</small>}</label>

export default function SecurityPanel({ initialTab = 'Users' }: { initialTab?: SecurityTab }) {
  const session = useAuthSession()
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedEmployeeId = Number(searchParams.get('employeeId')) > 0 ? Number(searchParams.get('employeeId')) : 0
  const linkedUserRoute = useRef('')
  const provisionRoute = useRef('')
  const clientScopeId = session?.user.clientId
  const clientScopedAdmin = Boolean(clientScopeId && !session?.user.permissions.includes('security.manage'))
  const canAssignSelectedClients = !clientScopeId && session?.user.clientAccessMode === 'Legacy' && Boolean(session?.user.permissions.includes('security.manage'))
  const [users, setUsers] = useState<AuthUser[]>([]), [roles, setRoles] = useState<AuthRole[]>([]), [permissions, setPermissions] = useState<AuthPermission[]>([]), [auditLogs, setAuditLogs] = useState<AuditLog[]>([])
  const [clients, setClients] = useState<Client[]>([]), [employees, setEmployees] = useState<Employee[]>([]), [workLocations, setWorkLocations] = useState<WorkLocation[]>([])
  const [user, setUser] = useState(user0), [role, setRole] = useState(role0), [msg, setMsg] = useState(''), [directoryClientId, setDirectoryClientId] = useState(clientScopeId ? String(clientScopeId) : '')
  const [userDrawerOpen, setUserDrawerOpen] = useState(false), [roleDrawerOpen, setRoleDrawerOpen] = useState(false), [createdCredentials, setCreatedCredentials] = useState<{ email: string; password: string } | null>(null), [saving, setSaving] = useState(false)
  const [resetMustChangePassword, setResetMustChangePassword] = useState(true)
  const [passwordPolicyOverride, setPasswordPolicyOverride] = useState<boolean | null>(null)
  const [roleSourceUser, setRoleSourceUser] = useState<AuthUser | null>(null)
  const [transferCopiedRoles, setTransferCopiedRoles] = useState(false)
  const [roleCopySource, setRoleCopySource] = useState<AuthUser | null>(null)
  const [roleCopyMode, setRoleCopyMode] = useState<'new' | 'existing'>('existing')
  const [existingRoleTargetIds, setExistingRoleTargetIds] = useState<number[]>([])
  const [roleCopySubmitting, setRoleCopySubmitting] = useState(false)
  const [accessRole, setAccessRole] = useState<AuthRole | null>(null), [accessPermissions, setAccessPermissions] = useState<string[]>([]), [savingAccess, setSavingAccess] = useState(false)
  const [accessModule, setAccessModule] = useState('')
  const [accessHiddenNavigationIds, setAccessHiddenNavigationIds] = useState<string[]>([])
  const [provisionOpen, setProvisionOpen] = useState(false), [provisionLoading, setProvisionLoading] = useState(false), [provisionRows, setProvisionRows] = useState<EmployeeLoginProvisionPreview[]>([])
  const [selectedProvisionKeys, setSelectedProvisionKeys] = useState<string[]>([]), [provisionPassword, setProvisionPassword] = useState(''), [provisionRoles, setProvisionRoles] = useState<string[]>(['employee'])
  const [provisionResult, setProvisionResult] = useState<EmployeeLoginProvisionResponse | null>(null)
  const [provisionPasswordMode, setProvisionPasswordMode] = useState<EmployeePasswordMode>('Shared')
  const [provisionVisibleKeys, setProvisionVisibleKeys] = useState<string[]>([])
  const provisionGeneration = useRef(0), provisionSubmitting = useRef<number | null>(null)
  const provisionScope = `${session?.user.id || 0}:${directoryClientId}`
  const provisionScopeRef = useRef(provisionScope)
  provisionScopeRef.current = provisionScope
  const [provisionOpenedScope, setProvisionOpenedScope] = useState('')
  const [userTemplateDownloaded, setUserTemplateDownloaded] = useState(false), [userImportData, setUserImportData] = useState<ImportPreviewData | null>(null), [userImportPreview, setUserImportPreview] = useState<BulkUploadPreviewState>(emptyBulkUploadPreview), [userImporting, setUserImporting] = useState(false)
  const [userUpload, setUserUpload] = useState<SecurityUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [directoryView, setDirectoryView] = useSessionPreference<RecruitmentView>(`security.ui:${session?.user.id || 0}:${clientScopeId || directoryClientId || 'all'}:${initialTab}:view`, 'Table')

  const activeClientIds = useMemo(() => new Set(clients.map(client => client.id)), [clients])
  const usedEmployeeIds = useMemo(() => new Set(users.filter(item => item.id !== user.id && item.employeeId).map(item => item.employeeId as number)), [users, user.id])
  const usedEmails = useMemo(() => new Set(users.filter(item => item.id !== user.id).map(item => normalizeEmail(item.email)).filter(Boolean)), [users, user.id])
  const allUsedEmployeeIds = useMemo(() => new Set(users.filter(item => item.employeeId).map(item => item.employeeId as number)), [users])
  const allUsedEmails = useMemo(() => new Set(users.map(item => normalizeEmail(item.email)).filter(Boolean)), [users])
  const employeeByCode = useMemo(() => new Map(employees.map(employee => [employee.employeeCode.trim().toLowerCase(), employee])), [employees])
  const roleLookup = useMemo(() => new Map(roles.flatMap(role => [[role.code.toLowerCase(), role.code], [normalizeKey(role.name), role.code]])), [roles])
  const groupedPermissions = useMemo(() => {
    const groups = permissions.reduce<Record<string, AuthPermission[]>>((items, permission) => {
      const module = permission.module || 'General'
      return { ...items, [module]: [...(items[module] ?? []), permission] }
    }, {})
    return Object.entries(groups).sort(([left], [right]) => left.localeCompare(right))
  }, [permissions])
  const employeeOptions = employees.filter(employee => (!user.clientId || employee.clientId === Number(user.clientId)) && (String(employee.id) === user.employeeId || (!usedEmployeeIds.has(employee.id) && !usedEmails.has(normalizeEmail(employee.workEmail)))))
  const linkedEmployee = employees.find(employee => Number(employee.id) === linkedEmployeeId)
  const unlinkedEmployees = employees.filter(employee => (!linkedEmployeeId || Number(employee.id) === linkedEmployeeId) && employee.isActive && employee.workEmail && !allUsedEmployeeIds.has(employee.id) && !allUsedEmails.has(normalizeEmail(employee.workEmail)) && (!directoryClientId || employee.clientId === Number(directoryClientId)))
  const visibleUsers = users.filter(item => (!linkedEmployeeId || Number(item.employeeId) === linkedEmployeeId)
    && (!item.clientId || activeClientIds.has(item.clientId))
    && (!directoryClientId || item.clientId === Number(directoryClientId) || item.clientAccessMode === 'Selected' && item.assignedClientIds?.includes(Number(directoryClientId))
      || linkedEmployeeId > 0 && linkedEmployee?.clientId === Number(directoryClientId)))
  const clearEmployeeReference = () => {
    const next = new URLSearchParams(searchParams)
    ;['employeeId', 'employeeLink', 'managerUserIds', 'userId', 'source'].forEach(key => next.delete(key))
    setSearchParams(next, { replace: true })
  }
  const rolePermissions = rolePermissionCodes
  const clientName = (clientId?: number | null) => clientId ? clients.find(client => client.id === clientId)?.name || `Client #${clientId}` : 'All clients'
  const selectDirectoryClient = (value: string) => {
    setDirectoryClientId(value); setUserTemplateDownloaded(false)
    const next = new URLSearchParams(searchParams)
    if (value) next.set('clientId', value); else next.delete('clientId')
    next.delete('provision')
    ;['employeeId', 'employeeLink', 'managerUserIds', 'userId', 'source'].forEach(key => next.delete(key))
    setSearchParams(next, { replace: true })
  }
  const userClientNames = (item: AuthUser) => item.clientAccessMode === 'Selected' ? `Selected: ${(item.assignedClientIds || []).map(id => clientName(id)).join(', ') || 'No active clients'}` : clientName(item.clientId)
  const roleName = (code: string) => roles.find(item => item.code === code)?.name || code
  const parseRoleCodes = (value: string, fallback: string[] = []) => {
    const selected = unique(value.split(/[;,|]/).map(item => {
      const clean = item.trim()
      return roleLookup.get(clean.toLowerCase()) || roleLookup.get(normalizeKey(clean)) || clean.toLowerCase()
    })).filter(code => roles.some(role => role.code === code))
    return selected.length ? selected : fallback
  }

  useEffect(() => { void load() }, [])
  useEffect(() => {
    if (clientScopeId) setDirectoryClientId(String(clientScopeId))
  }, [clientScopeId])
  useEffect(() => {
    const requested = Number(searchParams.get('clientId'))
    if (requested > 0 && clients.some(client => client.id === requested) && (!clientScopeId || requested === clientScopeId)) setDirectoryClientId(String(requested))
  }, [searchParams, clients, clientScopeId])
  useEffect(() => {
    provisionGeneration.current++
    provisionSubmitting.current = null
    setProvisionOpen(false); setProvisionRows([]); setProvisionVisibleKeys([]); setSelectedProvisionKeys([])
    setProvisionResult(null); setProvisionPassword(''); setProvisionLoading(false)
    return () => { provisionGeneration.current++ }
  }, [provisionScope])
  useEffect(() => { setUserDrawerOpen(false); setRoleDrawerOpen(false); setAccessRole(null) }, [initialTab])
  useEffect(() => {
    if (!accessRole) return
    if (!groupedPermissions.some(([module]) => module === accessModule)) setAccessModule(groupedPermissions[0]?.[0] ?? '')
  }, [accessRole, accessModule, groupedPermissions])

  const load = async () => {
    const data = await loadSecurityData()
    const activeClients = data.clients.filter(client => client.isActive && (!clientScopeId || client.id === clientScopeId))
    const activeIds = new Set(activeClients.map(client => client.id))
    setUsers(data.users.filter(item => !clientScopeId || item.clientId === clientScopeId))
    setRoles(data.roles)
    setPermissions(data.permissions)
    setAuditLogs(clientScopedAdmin ? [] : data.auditLogs)
    setClients(activeClients)
    setEmployees(data.employees.filter(employee => activeIds.has(employee.clientId)))
    setWorkLocations(data.workLocations.filter(location => location.isActive && activeIds.has(location.clientId)))
  }

  const toggle = (list: string[], value: string) => list.includes(value) ? list.filter(item => item !== value) : [...list, value]
  const setAllAccess = (items: AuthPermission[], selected: boolean) => {
    const codes = items.map(permission => permission.code)
    setAccessPermissions(current => selected ? Array.from(new Set([...current, ...codes])) : current.filter(code => !codes.includes(code)))
  }
  const setRoleModulePermissions = (items: AuthPermission[], selected: boolean) => {
    const codes = items.map(permission => permission.code)
    setRole(current => ({
      ...current,
      permissions: selected
        ? Array.from(new Set([...current.permissions, ...codes]))
        : current.permissions.filter(code => !codes.includes(code))
    }))
  }

  const openNewUser = () => { setCreatedCredentials(null); setResetMustChangePassword(true); setPasswordPolicyOverride(null); setRoleSourceUser(null); setTransferCopiedRoles(false); setUser({ ...user0, clientId: clientScopeId ? String(clientScopeId) : directoryClientId, clientScopeChoice: clientScopeId || directoryClientId ? 'Single' : 'All' }); setUserDrawerOpen(true) }
  const openRoleCopy = (source: AuthUser) => {
    const copyableRoles = source.roles.filter(code => roles.some(role => role.code === code))
    if (!copyableRoles.length) {
      setMsg('This user has no client-delegable roles available to copy.')
      return
    }
    setRoleCopySource(source)
    setRoleCopyMode('existing')
    setExistingRoleTargetIds([])
    setTransferCopiedRoles(false)
  }
  const copyRolesToNewUser = () => {
    if (!roleCopySource) return
    const copyableRoles = roleCopySource.roles.filter(code => roles.some(role => role.code === code))
    setCreatedCredentials(null)
    setResetMustChangePassword(true)
    setPasswordPolicyOverride(null)
    setRoleSourceUser(roleCopySource)
    setTransferCopiedRoles(false)
    setUser({ ...user0, roles: copyableRoles, clientId: roleCopySource.clientId ? String(roleCopySource.clientId) : '', clientScopeChoice: roleCopySource.clientAccessMode === 'Selected' ? 'Selected' : roleCopySource.clientId ? 'Single' : 'All', assignedClientIds: [...(roleCopySource.assignedClientIds || [])] })
    setRoleCopySource(null)
    setUserDrawerOpen(true)
  }
  const scopedRoleClientIds = roleCopySource
    ? new Set(roleCopySource.roles.map(code => roles.find(role => role.code === code)).filter(role => role && !role.isSystem && role.clientId).map(role => role?.clientId as number))
    : new Set<number>()
  const existingRoleTargets = roleCopySource
    ? users.filter(item => item.id !== roleCopySource.id && (clientScopedAdmin || scopedRoleClientIds.size === 0 || Array.from(scopedRoleClientIds).every(clientId => item.clientId === clientId)))
    : []
  const applyRolesToExistingUsers = async () => {
    if (!roleCopySource || existingRoleTargetIds.length === 0) {
      setMsg('Select at least one existing user.')
      return
    }
    setRoleCopySubmitting(true)
    try {
      const response = await copySecurityUserRoles({
        sourceUserId: roleCopySource.id,
        targetUserIds: existingRoleTargetIds,
        roles: roleCopySource.roles.filter(code => roles.some(role => role.code === code)),
        removeFromSource: transferCopiedRoles
      })
      if (!response.ok) {
        setMsg(response.error || 'Unable to copy roles to the selected users.')
        return
      }
      setMsg(`${response.data?.updatedUsers ?? existingRoleTargetIds.length} user(s) updated.${transferCopiedRoles ? ' Roles were removed from the source user.' : ''}`)
      setRoleCopySource(null)
      setExistingRoleTargetIds([])
      setTransferCopiedRoles(false)
      await load()
    } catch {
      setMsg('Unable to reach the server while copying roles.')
    } finally {
      setRoleCopySubmitting(false)
    }
  }
  const editUser = (selected: AuthUser) => {
    setCreatedCredentials(null)
    setResetMustChangePassword(true)
    setPasswordPolicyOverride(null)
    setRoleSourceUser(null)
    setTransferCopiedRoles(false)
    setUser({ id: selected.id, email: selected.email, displayName: selected.displayName, mobile: selected.mobile || '', password: '', clientId: selected.clientId ? String(selected.clientId) : '', clientScopeChoice: selected.clientAccessMode === 'Selected' ? 'Selected' : selected.clientId ? 'Single' : 'All', assignedClientIds: [...(selected.assignedClientIds || [])], employeeId: selected.employeeId ? String(selected.employeeId) : '', recruitmentScopeMode: selected.recruitmentScopeMode || 'Client', recruitmentLocationIds: selected.recruitmentLocationIds || [], isActive: selected.isActive, mustChangePassword: selected.mustChangePassword, allowMultipleSessions: selected.allowMultipleSessions === true, roles: selected.roles })
    setUserDrawerOpen(true)
  }
  useEffect(() => {
    const requestedUser = Number(searchParams.get('userId'))
    const routeKey = `${requestedUser}:${linkedEmployeeId}:${directoryClientId}`
    if (!requestedUser) { linkedUserRoute.current = ''; return }
    if (linkedUserRoute.current === routeKey) return
    const selected = visibleUsers.find(item => Number(item.id) === requestedUser)
    if (!selected) return
    linkedUserRoute.current = routeKey
    editUser(selected)
  }, [searchParams, users, employees, directoryClientId])
  const openNewRole = () => { setRole(role0); setRoleDrawerOpen(true) }
  const editRole = (selected: AuthRole) => {
    setRole({ id: selected.id, code: selected.code, name: selected.name, description: selected.description || '', permissions: rolePermissions(selected), hiddenNavigationIds: selected.hiddenNavigationIds || [], isSystem: selected.isSystem })
    setRoleDrawerOpen(true)
  }
  const openAccess = (selected: AuthRole) => { setAccessRole(selected); setAccessPermissions(rolePermissions(selected)); setAccessHiddenNavigationIds(selected.hiddenNavigationIds || []); setAccessModule(groupedPermissions[0]?.[0] ?? '') }

  const saveUser = async () => {
    if (!user.displayName.trim() || !user.email.trim()) { setMsg('Display name and email/login ID are required.'); return }
    if (user.id === 0 && !user.password.trim()) { setMsg('Temporary password is required for a new user.'); return }
    if (user.roles.length === 0) { setMsg('Select at least one role before saving the user.'); return }
    if (user.clientScopeChoice === 'Selected' && !canAssignSelectedClients) { setMsg('Selected clients require the updated API and an unrestricted security administrator.'); return }
    if (user.clientScopeChoice === 'Single' && !user.clientId) { setMsg('Select the client for Single client access.'); return }
    if (user.clientScopeChoice === 'Selected' && !user.assignedClientIds.length) { setMsg('Select at least one assigned client.'); return }
    if (user.clientScopeChoice === 'Selected' && user.employeeId) { setMsg('Selected clients are available for standalone business users. Remove the employee link first.'); return }
    if (user.recruitmentScopeMode === 'EmployeeLocation' && !user.employeeId) { setMsg('Link an employee before using employee work-location visibility.'); return }
    if (user.recruitmentScopeMode === 'SelectedLocations' && user.recruitmentLocationIds.length === 0) { setMsg('Select at least one recruitment location.'); return }
    setSaving(true)
    try {
      const body = {
        id: user.id,
        email: user.email.trim(),
        displayName: user.displayName.trim(),
        mobile: user.mobile.trim(),
        password: user.password,
        clientId: user.clientScopeChoice === 'Single' && user.clientId ? Number(user.clientId) : null,
        clientAccessMode: user.clientScopeChoice === 'Selected' ? 'Selected' : 'Legacy',
        assignedClientIds: user.clientScopeChoice === 'Selected' ? user.assignedClientIds : [],
        employeeId: user.employeeId ? Number(user.employeeId) : null,
        recruitmentScopeMode: user.recruitmentScopeMode,
        recruitmentLocationIds: user.recruitmentScopeMode === 'SelectedLocations' ? user.recruitmentLocationIds : [],
        isActive: user.isActive,
        allowMultipleSessions: user.allowMultipleSessions,
        roles: user.roles,
        roleSourceUserId: roleSourceUser?.id ?? null,
        transferRoles: Boolean(roleSourceUser && transferCopiedRoles),
        ...(user.id === 0
          ? { mustChangePassword: user.mustChangePassword }
          : user.password.trim()
            ? { mustChangePassword: resetMustChangePassword }
            : passwordPolicyOverride === null ? {} : { mustChangePassword: passwordPolicyOverride }),
      }
      const response = await saveSecurityUser(body, user.clientScopeChoice === 'Selected' || users.some(item => item.id === user.id && item.clientAccessMode === 'Selected'))
      setMsg(response.ok ? 'User saved and role assignments updated.' : response.error || 'User save failed.')
      if (response.ok) {
        if (user.id === 0) setCreatedCredentials({ email: body.email, password: body.password })
        setUser(user0)
        setUserDrawerOpen(false)
        await load()
      }
    } catch {
      setMsg('Unable to reach the server while saving user.')
    } finally {
      setSaving(false)
    }
  }

  const saveRole = async () => {
    if (!role.code.trim() || !role.name.trim()) { setMsg('Role code and role name are required.'); return }
    setSaving(true)
    try {
      const response = await saveSecurityRole({ id: role.id, code: role.code.trim(), name: role.name.trim(), description: role.description.trim(), permissions: role.permissions, hiddenNavigationIds: role.hiddenNavigationIds })
      setMsg(response.ok ? 'Role permissions and menu visibility saved.' : response.error || 'Role save failed.')
      if (response.ok) { setRole(role0); setRoleDrawerOpen(false); await load(); window.dispatchEvent(new Event('payroll:client-access-refresh')) }
    } catch {
      setMsg('Unable to reach the server while saving role.')
    } finally {
      setSaving(false)
    }
  }

  const saveAccess = async () => {
    if (!accessRole) return
    setSavingAccess(true)
    try {
      const response = await saveSecurityRole({ id: accessRole.id, code: accessRole.code, name: accessRole.name, description: accessRole.description || '', permissions: accessPermissions, hiddenNavigationIds: accessHiddenNavigationIds })
      setMsg(response.ok ? 'Role permissions and menu visibility saved.' : response.error || 'Role access update failed.')
      if (response.ok) { setAccessRole(null); await load(); window.dispatchEvent(new Event('payroll:client-access-refresh')) }
    } catch {
      setMsg('Unable to reach the server while updating role access.')
    } finally {
      setSavingAccess(false)
    }
  }

  const removeUser = async (selected: AuthUser) => {
    if (!window.confirm(`Delete user ${selected.displayName || selected.email}?`)) return
    const response = await deleteSecurityUser(selected.id)
    if (response.ok) {
      setMsg('User deleted successfully.')
      if (user.id === selected.id) {
        setUser(user0)
        setUserDrawerOpen(false)
      }
      await load()
      return
    }
    setMsg(response.error || 'Unable to delete user.')
  }

  const removeRole = async (selected: AuthRole) => {
    if (!selected.isSystem && !window.confirm(`Delete role ${selected.name}?`)) return
    const response = await deleteSecurityRole(selected.id)
    if (response.ok) {
      setMsg('Role deleted successfully.')
      if (role.id === selected.id) {
        setRole(role0)
        setRoleDrawerOpen(false)
      }
      if (accessRole?.id === selected.id) setAccessRole(null)
      await load()
      return
    }
    setMsg(response.error || 'Unable to delete role.')
  }

  const useEmployee = (employeeId: string) => {
    const selected = employees.find(employee => String(employee.id) === employeeId)
    setUser({ ...user, employeeId, clientScopeChoice: selected ? 'Single' : user.clientScopeChoice, assignedClientIds: selected ? [] : user.assignedClientIds, clientId: selected ? String(selected.clientId) : user.clientId, email: selected?.workEmail || user.email, displayName: selected ? `${selected.firstName} ${selected.lastName}`.trim() : user.displayName, roles: user.roles.includes('employee') ? user.roles : [...user.roles, 'employee'] })
  }
  const provisionEmployee = (employee: Employee) => {
    setCreatedCredentials(null)
    setUser({ ...user0, employeeId: String(employee.id), clientScopeChoice: 'Single', clientId: String(employee.clientId), email: employee.workEmail, displayName: `${employee.firstName} ${employee.lastName}`.trim(), mobile: employee.personalDetails?.mobile || '', roles: ['employee'] })
    setUserDrawerOpen(true)
    setMsg(`Provisioning login access for ${employee.firstName} ${employee.lastName}.`)
  }

  const openProvisionModal = async () => {
    const token = ++provisionGeneration.current, scope = provisionScope
    setProvisionOpenedScope(scope)
    setProvisionOpen(true)
    setProvisionLoading(true)
    setProvisionRows([]); setProvisionVisibleKeys([]); setSelectedProvisionKeys([])
    setProvisionResult(null)
    setProvisionPassword('')
    setProvisionPasswordMode('Shared')
    setProvisionRoles(['employee'])
    try {
      const rows = await loadEmployeeProvisionPreview(directoryClientId)
      if (token !== provisionGeneration.current || scope !== provisionScopeRef.current) return
      setProvisionRows(rows)
      const handed = readOnboardingSelection(sessionStorage, session?.user.id || 0, Number(directoryClientId), 'employees')
      setSelectedProvisionKeys(rows.filter(row => handed === null || handed.includes(String(row.employeeId))).map(row => String(row.employeeId)))
      setProvisionVisibleKeys(rows.map(row => String(row.employeeId)))
      setMsg(rows.length ? `${rows.length} employees are ready for login provisioning.` : 'No pending employees found for login provisioning.')
    } catch {
      if (token !== provisionGeneration.current || scope !== provisionScopeRef.current) return
      setProvisionRows([])
      setSelectedProvisionKeys([])
      setMsg('Unable to load employee provisioning preview.')
    } finally {
      if (token === provisionGeneration.current && scope === provisionScopeRef.current) setProvisionLoading(false)
    }
  }
  useEffect(() => {
    const clientId = Number(searchParams.get('clientId'))
    const routeKey = `${session?.user.id}:${clientId}`
    if (searchParams.get('provision') !== '1') { provisionRoute.current = ''; return }
    if (clientId <= 0 || directoryClientId !== String(clientId) || !clients.some(client => client.id === clientId) || provisionRoute.current === routeKey) return
    provisionRoute.current = routeKey
    void openProvisionModal()
    const next = new URLSearchParams(searchParams); next.delete('provision'); setSearchParams(next, { replace: true })
  }, [searchParams, directoryClientId, clients, session?.user.id, setSearchParams])
  const runProvision = async () => {
    if (provisionSubmitting.current !== null || provisionLoading || provisionOpenedScope !== provisionScope) return
    if (selectedProvisionKeys.length === 0) { setMsg('Select at least one employee to import.'); return }
    if (provisionRoles.length === 0) { setMsg('Select at least one role for imported employees.'); return }
    const token = ++provisionGeneration.current, scope = provisionScope
    provisionSubmitting.current = token
    setProvisionLoading(true)
    try {
      const response = await provisionEmployeeLogins({ employeeIds: selectedProvisionKeys.map(Number), roles: [...new Set(['employee', ...provisionRoles])], passwordMode: provisionPasswordMode, temporaryPassword: provisionPasswordMode === 'Shared' ? provisionPassword.trim() : '', mustChangePassword: true })
      if (token !== provisionGeneration.current || scope !== provisionScopeRef.current) return
      if (response.ok && response.data) {
        setProvisionResult(response.data)
        setProvisionRows([])
        setSelectedProvisionKeys([])
        setProvisionPassword('')
        clearOnboardingSelection(sessionStorage, session?.user.id || 0, Number(directoryClientId), 'employees')
        setMsg(`${response.data.createdCount} employee logins created, ${response.data.skippedCount} skipped.`)
        await load()
      } else {
        setMsg(response.error || 'Employee login import failed.')
      }
    } catch {
      if (token === provisionGeneration.current && scope === provisionScopeRef.current) setMsg('Unable to reach the server while importing employees.')
    } finally {
      if (provisionSubmitting.current === token) provisionSubmitting.current = null
      if (token === provisionGeneration.current && scope === provisionScopeRef.current) setProvisionLoading(false)
    }
  }

  const userImportRules = (): ImportPreviewRules => ({
    booleans: ['Active', 'Must Change Password'],
    unique: [['Email'], ['Employee Code']],
    custom: (row, rowNumber) => {
      const issues = []
      const selectedClientId = Number(directoryClientId || 0)
      const email = normalizeEmail(cell(row, 'Email'))
      const employeeCode = cell(row, 'Employee Code')
      const employee = employeeCode ? employeeByCode.get(employeeCode.toLowerCase()) : null
      const loginEmail = normalizeEmail(email || employee?.workEmail)
      const existingByEmail = loginEmail ? users.find(item => normalizeEmail(item.email) === loginEmail) : null
      const existingByEmployee = employee ? users.find(item => item.employeeId === employee.id) : null
      const tempPassword = cell(row, 'Temporary Password')
      const roleText = cell(row, 'Roles')
      const unknownRoles = unique(roleText.split(/[;,|]/).map(item => item.trim()).filter(Boolean)).filter(item => !roleLookup.has(item.toLowerCase()) && !roleLookup.has(normalizeKey(item)))
      if (!email && !employeeCode) issues.push({ rowNumber, column: 'Email', message: 'Email or Employee Code is required.' })
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) issues.push({ rowNumber, column: 'Email', message: 'Email must be valid.' })
      if (employeeCode && !employee) issues.push({ rowNumber, column: 'Employee Code', message: 'Employee Code was not found in Employee Master.' })
      if (employee && selectedClientId && employee.clientId !== selectedClientId) issues.push({ rowNumber, column: 'Employee Code', message: 'Employee Code belongs to another client.' })
      if (employeeCode && employee && !employee.workEmail && !email) issues.push({ rowNumber, column: 'Email', message: 'Employee work email is missing; provide Email in file.' })
      if (existingByEmployee && existingByEmail && existingByEmployee.id !== existingByEmail.id) issues.push({ rowNumber, column: 'Employee Code', message: 'Employee and Email are linked to different users.' })
      if (employeeCode && existingByEmployee && (!existingByEmail || existingByEmail.id !== existingByEmployee.id)) issues.push({ rowNumber, column: 'Employee Code', message: 'Employee already has a login with another email.' })
      if (!existingByEmail && !tempPassword) issues.push({ rowNumber, column: 'Temporary Password', message: 'Temporary Password is required for new users.' })
      if (!cell(row, 'Display Name') && !employee && !existingByEmail) issues.push({ rowNumber, column: 'Display Name', message: 'Display Name is required for standalone users.' })
      if (unknownRoles.length) issues.push({ rowNumber, column: 'Roles', message: `Unknown role(s): ${unknownRoles.join(', ')}.` })
      return issues
    }
  })

  const downloadUserTemplate = () => {
    if (!directoryClientId) { setMsg('Select a client before downloading the user upload template.'); return }
    const sampleEmployee = unlinkedEmployees[0] || employees.find(employee => employee.clientId === Number(directoryClientId))
    downloadXlsx('security-user-import-template.xlsx', [
      { name: 'Users', rows: [userImportHeaders, ['manager@company.com', 'Reporting Manager', '9876543210', '', 'mss_manager', 'Temp@12345', 'TRUE', 'TRUE'], [sampleEmployee?.workEmail || 'employee-login@company.com', `${sampleEmployee?.firstName || 'Employee'} ${sampleEmployee?.lastName || 'User'}`.trim(), sampleEmployee?.personalDetails?.mobile || '', sampleEmployee?.employeeCode || 'EMP001', 'employee', 'Temp@12345', 'TRUE', 'TRUE']] },
      { name: 'Roles', rows: [['Role Code', 'Role Name'], ...roles.map(item => [item.code, item.name])] }
    ])
    setUserTemplateDownloaded(true)
  }
  const uploadUserImport = async (file: File | null) => {
    if (!file) return
    if (!directoryClientId) { setMsg('Select a client before uploading users.'); return }
    try {
      const data = await parseImportPreviewFile(file)
      const issues = validateImportPreview(data, userImportRules())
      setUserImportData(data)
      setUserImportPreview({ open: true, title: 'Security user bulk upload preview', fileName: file.name, headers: data.headers, rows: data.rows, issues })
    } catch {
      setUserUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors: ['Unable to read selected file. Use the downloaded XLSX/CSV template.'] } })
    }
  }
  const confirmUserImport = async (previewDraft?: BulkUploadPreviewState) => {
    const importData = previewDraft ? { headers: previewDraft.headers, rows: previewDraft.rows } : userImportData
    if (!importData) return
    const rows = importData.rows
    setUserImportPreview(emptyBulkUploadPreview)
    setUserImporting(true)
    setUserUpload({ open: true, state: 'uploading', percent: 1, summary: { totalRows: rows.length, completedRows: 0, inserted: 0, updated: 0, errors: [] } })
    let inserted = 0, updated = 0
    const errors: string[] = []
    for (let index = 0; index < rows.length; index++) {
      const rowNumber = index + 2
      const map = rowMap(importData, rows[index])
      const employeeCode = cell(map, 'Employee Code')
      const employee = employeeCode ? employeeByCode.get(employeeCode.toLowerCase()) : null
      const email = normalizeEmail(cell(map, 'Email') || employee?.workEmail)
      const existing = users.find(item => normalizeEmail(item.email) === email)
      const standaloneDefaultRole = roles.some(role => role.code === 'mss_manager') ? 'mss_manager' : 'employee'
      const rolesForRow = parseRoleCodes(cell(map, 'Roles'), employee ? ['employee'] : [standaloneDefaultRole])
      const tempPassword = cell(map, 'Temporary Password')
      const clientId = employee?.clientId || Number(directoryClientId) || existing?.clientId || null
      const body = {
        id: existing?.id ?? 0,
        email,
        displayName: cell(map, 'Display Name') || (employee ? `${employee.firstName} ${employee.lastName}`.trim() : existing?.displayName || ''),
        mobile: cell(map, 'Mobile') || existing?.mobile || '',
        password: existing && !tempPassword ? '' : tempPassword,
        clientId,
        employeeId: employee?.id ?? existing?.employeeId ?? null,
        recruitmentScopeMode: existing?.recruitmentScopeMode || 'Client',
        recruitmentLocationIds: existing?.recruitmentLocationIds || [],
        isActive: parseFlag(cell(map, 'Active'), existing?.isActive ?? true),
        mustChangePassword: parseFlag(cell(map, 'Must Change Password'), existing?.mustChangePassword ?? true),
        roles: rolesForRow
      }
      const response = await saveSecurityUser(body, false, { toast: false, loader: false })
      if (response.ok) {
        if (existing) updated++
        else inserted++
      } else {
        errors.push(`Row ${rowNumber}: ${response.error || 'Unable to save user.'}`)
      }
      const completedRows = index + 1
      setUserUpload({ open: true, state: 'uploading', percent: Math.max(5, Math.round((completedRows / rows.length) * 100)), summary: { totalRows: rows.length, completedRows, inserted, updated, errors } })
    }
    setUserUpload({ open: true, state: errors.length ? 'error' : 'success', percent: 100, summary: { totalRows: rows.length, completedRows: rows.length, inserted, updated, errors } })
    setMsg(errors.length ? `${inserted + updated} user rows saved, ${errors.length} failed.` : `${inserted} users created, ${updated} users updated from bulk upload.`)
    setUserImportData(null)
    setUserImporting(false)
    await load()
  }

  const closeUserDrawer = () => { setUserDrawerOpen(false); setUser(user0); setResetMustChangePassword(true); setPasswordPolicyOverride(null); setCreatedCredentials(null); setRoleSourceUser(null); setTransferCopiedRoles(false) }
  const closeRoleDrawer = () => { setRoleDrawerOpen(false); setRole(role0) }
  const activeAccessGroup = groupedPermissions.find(([module]) => module === accessModule) ?? groupedPermissions[0]

  const renderUserDrawer = () => userDrawerOpen ? <div className="component-drawer-backdrop security-component-backdrop" onClick={closeUserDrawer}>
    <aside className="component-drawer security-component-drawer security-user-component-drawer" role="dialog" aria-modal="true" aria-label={user.id ? 'Edit user' : roleSourceUser ? 'Add user with copied roles' : 'Add user'} onClick={event => event.stopPropagation()}>
      <header><div><span className="eyebrow purple">User access</span><h3>{user.id ? 'Edit user' : roleSourceUser ? 'Add user with copied roles' : 'Add user'}</h3><p>{roleSourceUser ? `Roles are preselected from ${roleSourceUser.displayName || roleSourceUser.email}.` : 'Create an employee-linked login or a standalone business user.'}</p></div><button type="button" aria-label="Close user drawer" onClick={closeUserDrawer}>x</button></header>
      <div className="component-drawer-form security-component-drawer-form">
        {roleSourceUser && <Alert className="wide" type={transferCopiedRoles ? 'warning' : 'info'} showIcon message={transferCopiedRoles ? 'Transfer selected roles' : 'Copy selected roles'} description={<span>{transferCopiedRoles ? `After this new user is created, the selected roles will be removed from ${roleSourceUser.displayName || roleSourceUser.email}. ` : `${roleSourceUser.displayName || roleSourceUser.email} will keep the selected roles. `}<AntCheckbox disabled={roleSourceUser.id === session?.user.id} checked={transferCopiedRoles} onChange={event => setTransferCopiedRoles(event.target.checked)}>Remove these roles from source user after creation</AntCheckbox>{roleSourceUser.id === session?.user.id && <small>You can copy your own roles, but cannot transfer them while signed in.</small>}</span>} />}
        <InfoField label="User type" help="Choose employee-linked ESS access or a standalone business login."><SearchSelect value={user.roles.includes('employee') && user.employeeId ? 'employee' : 'business'} onChange={value => value === 'employee' ? setUser({ ...user, clientScopeChoice: 'Single', assignedClientIds: [], roles: ['employee'] }) : setUser({ ...user, employeeId: '', roles: ['mss_manager'] })} options={[{ value: 'business', label: 'Business user' }, { value: 'employee', label: 'Employee / ESS user' }]} /></InfoField>
        {!clientScopedAdmin && <InfoField label="Client access" help="Roles control pages and actions. Client access controls whose records this user can work with."><Select className="app-search-select" aria-label="User client access" value={user.clientScopeChoice} onChange={value => setUser({ ...user, clientScopeChoice: value, clientId: value === 'Single' ? user.clientId : '', assignedClientIds: value === 'Selected' ? user.assignedClientIds : [], employeeId: '', recruitmentScopeMode: 'Client', recruitmentLocationIds: [] })} options={[{ value: 'All', label: 'All clients' }, { value: 'Single', label: 'Single client' }, { value: 'Selected', label: 'Selected clients', disabled: !canAssignSelectedClients }]} /></InfoField>}
        {!clientScopedAdmin && user.clientScopeChoice === 'Single' && <InfoField label="Client" help="This user can access only the selected client."><SearchSelect value={user.clientId} onChange={value => setUser({ ...user, clientId: value, employeeId: '', recruitmentScopeMode: 'Client', recruitmentLocationIds: [] })} options={[{ value: '', label: 'Select a client' }, ...clients.map(clientChoice)]} /></InfoField>}
        {!clientScopedAdmin && user.clientScopeChoice === 'Selected' && <InfoField label="Assigned clients" help="Select every client this business user may access. Other clients are excluded from their data access." className="wide"><Select mode="multiple" aria-label="Assigned user clients" className="app-search-select" maxTagCount="responsive" value={user.assignedClientIds} onChange={values => setUser({ ...user, assignedClientIds: values, recruitmentLocationIds: user.recruitmentLocationIds.filter(id => workLocations.some(location => location.id === id && values.includes(location.clientId))) })} {...clientSelectProps(clients.map(clientChoice))} placeholder="Choose one or more clients" /></InfoField>}
        <InfoField label="Employee link" help={user.clientScopeChoice === 'Selected' ? 'Selected-client access is for standalone business users. Employee-linked ESS/MSS keeps its existing single-client scope.' : 'Employee Master records not yet linked to another login.'} className="wide"><SearchSelect disabled={user.clientScopeChoice === 'Selected'} value={user.employeeId} onChange={useEmployee} options={[{ value: '', label: 'No employee link' }, ...employeeOptions.map(employee => ({ value: employee.id, label: `${employee.firstName} ${employee.lastName} / ${employee.employeeCode} / ${employee.department}` }))]} /></InfoField>
        {!clientScopedAdmin && <InfoField label="Recruitment visibility" help="Roles control actions; this scope controls which positions and candidates are visible."><SearchSelect value={user.recruitmentScopeMode} onChange={value => setUser({ ...user, recruitmentScopeMode: value as typeof user.recruitmentScopeMode, recruitmentLocationIds: value === 'SelectedLocations' ? user.recruitmentLocationIds : [] })} options={[{ value: 'Client', label: 'All assigned-client positions' }, ...(user.clientScopeChoice === 'Selected' ? [] : [{ value: 'EmployeeLocation', label: 'Employee work location only' }]), { value: 'SelectedLocations', label: 'Selected locations' }]} /></InfoField>}
        {!clientScopedAdmin && user.recruitmentScopeMode === 'SelectedLocations' && <InfoField label="Visible recruitment locations" help="Select one or more HO, Tech Centre or ARO locations." className="wide"><Select mode="multiple" className="app-search-select" popupClassName="app-search-select-dropdown" showSearch optionFilterProp="label" value={user.recruitmentLocationIds} onChange={values => setUser({ ...user, recruitmentLocationIds: values })} options={workLocations.filter(location => user.clientScopeChoice === 'Selected' ? user.assignedClientIds.includes(location.clientId) : !user.clientId || location.clientId === Number(user.clientId)).map(location => ({ value: location.id, label: `${location.name}${location.city ? ` / ${location.city}` : ''}` }))} placeholder="Select visible locations" /></InfoField>}
        <InfoField label="Display name"><Input value={user.displayName} onChange={event => setUser({ ...user, displayName: event.target.value })} /></InfoField>
        <InfoField label="Email / Login ID"><Input value={user.email} onChange={event => setUser({ ...user, email: event.target.value })} /></InfoField>
        <InfoField label="Mobile number"><Input value={user.mobile} onChange={event => setUser({ ...user, mobile: event.target.value })} /></InfoField>
        <InfoField label={user.id ? 'Reset password' : 'Temporary password'} help={user.id ? 'Leave blank to preserve both the current password and its first-login status.' : 'Required for a new login.'}><Input.Password value={user.password} onChange={event => setUser({ ...user, password: event.target.value })} placeholder={user.id ? 'Leave blank to keep existing' : 'Enter temporary password'} /></InfoField>
        <InfoField label="Status"><SearchSelect value={user.isActive ? 'active' : 'inactive'} onChange={value => setUser({ ...user, isActive: value === 'active' })} options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }]} /></InfoField>
        <InfoField label="Login sessions" help={`Applies to Admin and ESS/MSS. ${user.allowMultipleSessions ? 'Multiple tabs or devices can sign in separately.' : user.id && users.some(item => item.id === user.id && item.allowMultipleSessions === true) ? 'Saving Off keeps the most recent active session and signs out older sessions.' : 'Off allows one active login at a time.'}`}><AntCheckbox data-testid="allow-multiple-logins" checked={user.allowMultipleSessions} disabled={saving} onChange={event => setUser({ ...user, allowMultipleSessions: event.target.checked })}>Allow multiple logins</AntCheckbox></InfoField>
        {user.id === 0
          ? <InfoField label="Password policy"><AntCheckbox checked={user.mustChangePassword} onChange={event => setUser({ ...user, mustChangePassword: event.target.checked })}>Require change on first login</AntCheckbox></InfoField>
          : <InfoField label="Password policy" help={user.password.trim() ? 'This setting applies to the explicit password reset above.' : passwordPolicyOverride === null ? 'Role, client and status edits preserve the current password policy.' : 'This password-policy change will be applied when you update the user.'}>
            {user.password.trim()
              ? <AntCheckbox data-testid="require-change-after-reset" checked={resetMustChangePassword} onChange={event => setResetMustChangePassword(event.target.checked)}>Require change after reset</AntCheckbox>
              : user.mustChangePassword
                ? <AntCheckbox data-testid="clear-first-login-requirement" checked={passwordPolicyOverride === false} onChange={event => setPasswordPolicyOverride(event.target.checked ? false : null)}>Clear first-login requirement</AntCheckbox>
                : <AntCheckbox data-testid="require-change-next-login" checked={passwordPolicyOverride === true} onChange={event => setPasswordPolicyOverride(event.target.checked ? true : null)}>Require change on next login</AntCheckbox>}
            <Tag data-testid="password-policy-current" color={user.mustChangePassword ? 'gold' : 'green'}>{user.mustChangePassword ? 'Currently: change required' : 'Currently: password active'}</Tag>
          </InfoField>}
        <div className="security-drawer-section wide security-role-assignment"><div className="security-mini-access"><b>Role assignment</b><span>{user.roles.length} selected</span></div><p className="role-picker-help">Choose only the access this user needs. Selected roles combine their permissions.</p><div className="security-role-picker-grid">{roles.map(item => <label data-testid={`role-assignment-card-${testIdPart(item.code)}`} className={`security-role-choice ${user.roles.includes(item.code) ? 'selected' : ''}`} key={item.code} title={item.description}><input type="checkbox" checked={user.roles.includes(item.code)} onChange={() => setUser({ ...user, roles: toggle(user.roles, item.code) })} /><div className="security-role-choice-content"><header><strong>{item.name}</strong><code>{item.code}</code></header><RoleAccessSummary item={item} permissions={permissions} compact /></div></label>)}</div></div>
      </div>
      <footer><button type="button" className="secondary" onClick={closeUserDrawer}>Cancel</button><button type="button" disabled={saving} onClick={() => void saveUser()}>{saving ? 'Saving...' : user.id ? 'Update user' : 'Create user'}</button></footer>
    </aside>
  </div> : null

  const renderRoleDrawer = () => roleDrawerOpen ? <div className="component-drawer-backdrop security-component-backdrop" onClick={closeRoleDrawer}>
    <aside className="component-drawer security-component-drawer" role="dialog" aria-modal="true" aria-label={role.id ? 'Edit role' : 'Add role'} onClick={event => event.stopPropagation()}>
      <header><div><span className="eyebrow purple">Role management</span><h3>{role.id ? role.isSystem ? 'Edit system role' : 'Edit role' : 'Add role'}</h3><p>Define access bundles, then tune detailed access with Manage Access.</p></div><button type="button" aria-label="Close role drawer" onClick={closeRoleDrawer}>x</button></header>
      <div className="component-drawer-form security-component-drawer-form">
        <InfoField label="Role code" help="Code is locked after creation."><Input value={role.code} disabled={role.id > 0} onChange={event => setRole({ ...role, code: event.target.value })} placeholder="payroll_viewer" /></InfoField>
        <InfoField label="Role name" help={role.isSystem ? 'System role names are maintained by the catalog.' : undefined}><Input value={role.name} disabled={role.isSystem} onChange={event => setRole({ ...role, name: event.target.value })} /></InfoField>
        <InfoField label="Description" className="wide"><Input value={role.description} disabled={role.isSystem} onChange={event => setRole({ ...role, description: event.target.value })} /></InfoField>
        <section className="security-drawer-section wide security-role-menu-section">
          <NavigationVisibilityGrid hiddenIds={role.hiddenNavigationIds} onChange={ids => setRole(current => ({ ...current, hiddenNavigationIds: ids }))} disabled={saving || role.code.toLowerCase() === 'super_admin'} />
          {role.code.toLowerCase() === 'super_admin' && <p className="role-picker-help">Super Admin keeps full navigation so configuration can always be restored.</p>}
        </section>
        <div className="security-drawer-section wide security-permission-section">
          <div className="security-mini-access"><b>Permissions</b><span>{role.permissions.length} selected</span></div>
          <p className="role-picker-help">Expand a module to review its permissions. Module counts show what is already selected.</p>
          <div className="security-permission-accordion">
            {groupedPermissions.map(([module, items]) => {
              const selectedCount = items.filter(permission => role.permissions.includes(permission.code)).length
              return <details key={module}>
                <summary><span><strong>{module}</strong><small>{items.length} permissions</small></span><em>{selectedCount}/{items.length}</em></summary>
                <div className="security-permission-module-actions"><button type="button" onClick={() => setRoleModulePermissions(items, true)}>Select all</button><button type="button" onClick={() => setRoleModulePermissions(items, false)}>Clear</button></div>
                <div className="permission-matrix security-permission-matrix">{items.map(permission => <label className={role.permissions.includes(permission.code) ? 'selected' : ''} key={permission.code}><input type="checkbox" checked={role.permissions.includes(permission.code)} onChange={() => setRole({ ...role, permissions: toggle(role.permissions, permission.code) })} /><strong>{permission.name}</strong><small>{permission.code}</small></label>)}</div>
              </details>
            })}
          </div>
        </div>
      </div>
      <footer><button type="button" className="secondary" onClick={closeRoleDrawer}>Cancel</button><button type="button" disabled={saving} onClick={() => void saveRole()}>{saving ? 'Saving...' : role.id ? 'Update role' : 'Save role'}</button></footer>
    </aside>
  </div> : null

  const renderAccessDrawer = () => accessRole ? <div className="component-drawer-backdrop security-component-backdrop" onClick={() => setAccessRole(null)}>
    <aside className="component-drawer security-component-drawer security-access-component-drawer" role="dialog" aria-modal="true" aria-label="Manage role access" onClick={event => event.stopPropagation()}>
      <header><div><span className="eyebrow purple">Access matrix</span><h3>{accessRole.name}</h3><p>Users receive combined permissions from every assigned role.</p></div><button type="button" aria-label="Close access drawer" onClick={() => setAccessRole(null)}>x</button></header>
      <div className="security-role-settings-content">
        <NavigationVisibilityGrid hiddenIds={accessHiddenNavigationIds} onChange={setAccessHiddenNavigationIds} disabled={savingAccess || accessRole.code.toLowerCase() === 'super_admin'} />
        {accessRole.code.toLowerCase() === 'super_admin' && <p className="role-picker-help">Super Admin keeps full navigation so configuration can always be restored.</p>}
        <details className="security-role-action-permissions"><summary>Action permissions <Tag>{accessPermissions.length} selected</Tag></summary>
        <div className="security-access-drawer-body">
        <nav className="security-access-side" aria-label="Permission modules">{groupedPermissions.map(([module, items]) => {
          const selectedCount = items.filter(permission => accessPermissions.includes(permission.code)).length
          return <button type="button" className={module === (activeAccessGroup?.[0] ?? '') ? 'active' : ''} key={module} onClick={() => setAccessModule(module)}><span>{module}</span><small>{selectedCount}/{items.length}</small></button>
        })}</nav>
        <section className="security-access-main">{activeAccessGroup && <><div className="security-access-tab-head"><b>{activeAccessGroup[0]}</b><Space><Button size="small" onClick={() => setAllAccess(activeAccessGroup[1], true)}>Select all</Button><Button size="small" onClick={() => setAllAccess(activeAccessGroup[1], false)}>Clear</Button></Space></div><div className="permission-matrix access-grid">{activeAccessGroup[1].map(permission => <label data-permission-code={permission.code} className={accessPermissions.includes(permission.code) ? 'selected' : ''} key={permission.code}><input type="checkbox" checked={accessPermissions.includes(permission.code)} onChange={() => setAccessPermissions(current => toggle(current, permission.code))} /><strong>{permission.name}</strong><small>{permission.code} · {permission.description}</small></label>)}</div></>}</section>
        </div></details>
      </div>
      <footer><button type="button" className="secondary" onClick={() => setAccessRole(null)}>Cancel</button><button type="button" disabled={savingAccess} onClick={() => void saveAccess()}>{savingAccess ? 'Saving...' : 'Save Changes'}</button></footer>
    </aside>
  </div> : null

  const downloadCreatedLogins = () => {
    if (!provisionResult) return
    const credentials = createdEmployeeCredentials(provisionResult)
    if (!credentials.length) return
    downloadXlsx('new-employee-ess-logins.xlsx', [{ name: 'New ESS logins', rows: [
      ['Employee code', 'Employee name', 'Login ID', 'Temporary password', 'ESS portal', 'First login'],
      ...credentials.map(row => [row.employeeCode, row.employeeName, row.loginId, row.temporaryPassword, row.essUrl, 'Change temporary password']),
    ] }])
  }
  const renderProvisionModal = () => <Modal className="employee-provision-modal employee-provision-simple" title="Create ESS logins" open={provisionOpen && provisionOpenedScope === provisionScope} maskClosable={!provisionLoading} closable={!provisionLoading} onCancel={() => { if (!provisionLoading) setProvisionOpen(false) }} footer={<Space wrap><Button disabled={provisionLoading} onClick={() => setProvisionOpen(false)}>Close</Button>{!provisionResult && <Button type="primary" icon={<ImportOutlined />} loading={provisionLoading} disabled={!selectedProvisionKeys.length} onClick={() => void runProvision()}>Create logins ({selectedProvisionKeys.length})</Button>}</Space>} width="min(1120px, 96vw)">
    {!provisionResult && <><div className="employee-provision-intro"><strong>{directoryClientId ? clientName(Number(directoryClientId)) : 'All permitted clients'}</strong><span>Employees are selected below. Choose their role and temporary password format, then create logins once.</span></div><div className="employee-provision-controls">
      <label><span>Roles for all selected employees</span><Select aria-label="Roles for selected ESS employees" mode="multiple" disabled={provisionLoading} showSearch optionFilterProp="label" maxTagCount="responsive" value={provisionRoles} onChange={values => setProvisionRoles([...new Set(['employee', ...values])])} options={roles.filter(item => item.code === 'employee' || (!roleAccessFacts(item, permissions).adminPortal && rolePermissionCodes(item).some(code => /^(?:ess|mss)\./i.test(code)))).map(item => ({ value: item.code, label: item.name, disabled: item.code === 'employee' }))} /><small>Employee self-service is always included. Add an ESS/MSS role when needed.</small></label>
      <label><span>Temporary password format</span><Select aria-label="Temporary password format" disabled={provisionLoading} value={provisionPasswordMode} onChange={setProvisionPasswordMode} options={[
        { value: 'Shared', label: 'One password for this selection' }, { value: 'EmployeeCode', label: 'Employee code' }, { value: 'Email', label: 'Employee email' }, { value: 'Mobile', label: 'Employee mobile number' }, { value: 'ClientPolicy', label: 'Existing client ESS policy' },
      ]} /><small>{provisionPasswordMode === 'Shared' ? 'Enter one password or leave it blank to generate one for this selection.' : provisionPasswordMode === 'ClientPolicy' ? 'Uses the configured client policy. Existing user passwords stay unchanged.' : 'Uses each employee’s value. A generated temporary password covers missing values.'}</small></label>
      {provisionPasswordMode === 'Shared' && <label className="employee-provision-password"><span>Temporary password</span><Input.Password disabled={provisionLoading} value={provisionPassword} onChange={event => setProvisionPassword(event.target.value)} placeholder="Leave blank to generate one password" autoComplete="new-password" /></label>}
      <AntCheckbox disabled checked>Change password on first login</AntCheckbox>
    </div><div className="employee-provision-selection"><Space wrap><Button size="small" disabled={provisionLoading || !provisionVisibleKeys.length} onClick={() => setSelectedProvisionKeys(current => [...new Set([...current, ...provisionVisibleKeys])])}>Select all matching</Button><Button size="small" disabled={provisionLoading || !selectedProvisionKeys.length} onClick={() => setSelectedProvisionKeys([])}>Clear selection</Button><span>{selectedProvisionKeys.length} selected</span></Space><small>Existing logins are skipped; their passwords are kept.</small></div></>}
    {provisionResult ? <div className="provision-result">
      <div className="access-credentials"><b>{provisionResult.createdCount} logins created · {provisionResult.skippedCount} skipped</b><span>Download login details for newly created accounts. Existing accounts and passwords were kept.</span>{provisionPasswordMode === 'Shared' && provisionResult.createdCount > 0 && provisionResult.temporaryPassword && <span>Temporary password: <strong>{provisionResult.temporaryPassword}</strong></span>}<Button icon={<DownloadOutlined />} disabled={!createdEmployeeCredentials(provisionResult).length} onClick={downloadCreatedLogins}>Download new login details</Button></div>
      <DataTable rows={provisionResult.results} hideExport getRowId={(row, index) => row.userId || `${row.employeeId}-${index}`} exportFileName="employee-login-import-result" columns={[
        { key: 'employeeCode', label: 'Employee Code' },
        { key: 'employeeName', label: 'Employee' },
        { key: 'email', label: 'Login ID' },
        { key: 'temporaryPassword', label: 'Temporary password', value: row => row.status === 'Created' ? row.temporaryPassword || provisionResult.temporaryPassword || 'Not returned' : 'Existing password kept' },
        { key: 'status', label: 'Status', render: row => <Tag color={row.status === 'Created' ? 'green' : 'gold'}>{row.status}</Tag> },
        { key: 'message', label: 'Message', width: '240px' }
      ]} />
    </div> : <DataTable rows={provisionRows} getRowId={row => row.employeeId} loading={provisionLoading} onVisibleRowsChange={visible => setProvisionVisibleKeys(current => { const next = visible.map(row => String(row.employeeId)); return current.length === next.length && current.every((id, index) => id === next[index]) ? current : next })} emptyText={provisionLoading ? 'Loading employees...' : 'No employees are pending login creation.'} exportFileName="employee-login-provision-preview" rowSelection={{ selectedRowKeys: selectedProvisionKeys, onChange: keys => setSelectedProvisionKeys(keys.map(key => String(key))), getCheckboxProps: () => ({ disabled: provisionLoading }) }} columns={[
      { key: 'clientName', label: 'Client', width: '180px' },
      { key: 'employeeCode', label: 'Employee Code' },
      { key: 'employeeName', label: 'Employee', width: '190px' },
      { key: 'workEmail', label: 'Work Email', width: '220px' },
      { key: 'department', label: 'Department' },
      { key: 'designation', label: 'Designation' }
    ]} />}
  </Modal>

  const renderRoleCopyModal = () => <Modal
    className="security-role-copy-modal"
    title="Copy or transfer roles"
    open={Boolean(roleCopySource)}
    onCancel={() => { setRoleCopySource(null); setExistingRoleTargetIds([]); setTransferCopiedRoles(false) }}
    width="min(820px, 96vw)"
    footer={<Space>
      <Button disabled={roleCopySubmitting} onClick={() => { setRoleCopySource(null); setExistingRoleTargetIds([]); setTransferCopiedRoles(false) }}>Cancel</Button>
      {roleCopyMode === 'new'
        ? <Button type="primary" onClick={copyRolesToNewUser}>Continue to new user</Button>
        : <Button type="primary" loading={roleCopySubmitting} disabled={!existingRoleTargetIds.length} onClick={() => void applyRolesToExistingUsers()}>Apply roles to {existingRoleTargetIds.length || 0} user(s)</Button>}
    </Space>}
  >
    {roleCopySource && <div className="security-role-copy-body">
      <Alert type="info" showIcon message={`Source: ${roleCopySource.displayName || roleCopySource.email}`} description={`${userClientNames(roleCopySource)} · Existing target roles will be preserved.`} />
      <div className="security-role-copy-mode" role="group" aria-label="Role assignment target type">
        <Button type={roleCopyMode === 'existing' ? 'primary' : 'default'} onClick={() => setRoleCopyMode('existing')}>Existing users</Button>
        <Button type={roleCopyMode === 'new' ? 'primary' : 'default'} onClick={() => setRoleCopyMode('new')}>New user</Button>
      </div>
      <div className="security-role-copy-summary">
        <b>Roles to apply</b>
        <Space size={[4, 6]} wrap>{roleCopySource.roles.filter(code => roles.some(role => role.code === code)).map(code => <Tag key={code}>{roleName(code)}</Tag>)}</Space>
      </div>
      {roleCopyMode === 'existing' && <>
        <label className="security-role-copy-targets">
          <span>Select existing users</span>
          <Select
            mode="multiple"
            showSearch
            allowClear
            optionFilterProp="label"
            value={existingRoleTargetIds}
            onChange={values => setExistingRoleTargetIds(values)}
            options={existingRoleTargets.map(item => ({ value: item.id, label: `${item.displayName} · ${item.email}${clientScopedAdmin ? '' : ` · ${userClientNames(item)}`}` }))}
            placeholder="Search and select one or more users"
            notFoundContent="No compatible users in this client"
            popupClassName="security-role-copy-dropdown"
            popupMatchSelectWidth={720}
          />
        </label>
        <AntCheckbox
          disabled={roleCopySource.id === session?.user.id}
          checked={transferCopiedRoles}
          onChange={event => setTransferCopiedRoles(event.target.checked)}
        >Remove these roles from source after assigning them</AntCheckbox>
        <small className="security-role-copy-warning">Leave this unchecked to give the same roles to multiple users. Checking it transfers the roles and removes them from the source only after all selected users are updated.</small>
      </>}
    </div>}
  </Modal>

  const renderUsers = () => <section className="security-page-stack">
    {msg && <Alert className="security-message-alert" type={/unable|required|failed|cannot/i.test(msg) ? 'warning' : 'info'} showIcon message={msg} closable onClose={() => setMsg('')} />}
    {!!linkedEmployeeId && <Alert showIcon type="info" message={`Linked logins: ${linkedEmployee ? `${linkedEmployee.firstName} ${linkedEmployee.lastName} / ${linkedEmployee.employeeCode}` : `Employee #${linkedEmployeeId}`}`}
      action={<Space wrap><Link to={`/employees/master?clientId=${linkedEmployee?.clientId || directoryClientId || ''}&employeeId=${linkedEmployeeId}&source=employee-links`}>Back to employee</Link><Button size="small" onClick={clearEmployeeReference}>Show all users</Button></Space>} />}
    <AntCard size="small" className="settings-panel settings-table-panel security-table-panel security-user-directory-panel">
      <div className="component-table-head security-table-head security-directory-head"><div><b>User directory</b><span>{visibleUsers.length} users · {unlinkedEmployees.length} awaiting login</span></div></div>
      {createdCredentials && <Alert className="security-message-alert" type="success" showIcon message="Login created" description={`Temporary password for ${createdCredentials.email}: ${createdCredentials.password}`} closable onClose={() => setCreatedCredentials(null)} />}
      <DataTable key={linkedEmployeeId || 'all'} view={directoryView} fillHeight rows={visibleUsers} getRowId={row => row.id} emptyText={linkedEmployeeId ? 'No linked login remains for this employee.' : 'No records'} exportFileName="security-users" actionsWidth={350} actions={row => <Space size={6} wrap><Button size="small" icon={<CopyOutlined />} onClick={() => openRoleCopy(row)}>Copy / transfer roles</Button><Button size="small" type="primary" onClick={() => editUser(row)}>Edit</Button><Button size="small" danger onClick={() => void removeUser(row)}>Delete</Button></Space>} columns={[
      { key: 'displayName', label: 'User', width: '190px' },
      { key: 'email', label: 'Email / Login ID', width: '220px' },
      { key: 'mobile', label: 'Mobile', value: row => row.mobile || '-' },
      { key: 'clientId', label: 'Client access', value: row => userClientNames(row), width: '220px' },
      { key: 'employeeId', label: 'Employee Link', value: row => row.employeeId ? `Employee #${row.employeeId}` : 'Standalone' },
      { key: 'roles', label: 'Roles', value: row => row.roles.map(roleName).join(', '), render: row => <Space size={4} wrap>{row.roles.map(code => <Tag key={code}>{roleName(code)}</Tag>)}</Space>, width: '240px' },
      { key: 'isActive', label: 'Status', value: row => row.isActive ? 'Active' : 'Inactive', render: row => <Tag color={row.isActive ? 'green' : 'red'}>{row.isActive ? 'Active' : 'Inactive'}</Tag> },
      { key: 'allowMultipleSessions', label: 'Login sessions', width: 140, value: row => row.allowMultipleSessions === true ? 'Multiple logins' : 'Single session', render: row => <Tag color={row.allowMultipleSessions === true ? 'blue' : 'default'}>{row.allowMultipleSessions === true ? 'Multiple' : 'Single'}</Tag> },
      { key: 'mustChangePassword', label: 'Password Change', value: row => row.mustChangePassword ? 'Required' : 'Not required' }
    ]} />
    </AntCard>
    <AntCard title="Employees awaiting login" size="small" className="settings-panel settings-table-panel security-table-panel">
      <div className="component-table-head security-table-head"><div><b>Employee login queue</b><span>Quick single-user provisioning from Employee Master.</span></div><Button icon={<ImportOutlined />} onClick={() => void openProvisionModal()}>Import Employees</Button></div>
      <DataTable view={directoryView} rows={unlinkedEmployees} getRowId={row => row.id} emptyText="No active employees are pending login creation." exportFileName="security-employees-without-login" actions={row => <Button size="small" onClick={() => provisionEmployee(row)}>Create user</Button>} columns={[
      { key: 'employeeCode', label: 'Employee Code' },
      { key: 'name', label: 'Employee', value: row => `${row.firstName} ${row.lastName}`.trim(), width: '190px' },
      { key: 'clientId', label: 'Client', value: row => clientName(row.clientId), width: '180px' },
      { key: 'workEmail', label: 'Work Email', width: '220px' },
      { key: 'department', label: 'Department' },
      { key: 'designation', label: 'Designation' }
    ]} />
    </AntCard>
  </section>

  const renderRoles = () => <section className="security-page-stack">
    {msg && <Alert className="security-message-alert" type={/unable|required|failed|cannot/i.test(msg) ? 'warning' : 'info'} showIcon message={msg} closable onClose={() => setMsg('')} />}
    <AntCard size="small" className="settings-panel settings-table-panel security-table-panel" aria-label="Role access bundles">
      <div className="component-table-head security-table-head"><div><b>Access bundles</b><span>{roles.length} roles / {permissions.length} permissions. Portal access and scope below are calculated from each role's current permissions.</span></div></div>
      <div className="security-role-overview-grid" data-testid="security-role-overview">{roles.map(item => <article className="security-role-overview-card" data-testid={`role-overview-card-${testIdPart(item.code)}`} key={item.id}>
        <header><div><span>{item.name}</span><code>{item.code}</code></div><Tag color={item.isSystem ? 'blue' : 'purple'}>{item.isSystem ? 'System' : 'Custom'}</Tag></header>
        <p>{item.description || 'No role description has been added.'}</p>
        <RoleAccessSummary item={item} permissions={permissions} />
        <footer><span>{rolePermissions(item).length} permissions</span><Space size={6}><Button size="small" type="primary" onClick={() => editRole(item)}>Edit</Button><Button size="small" icon={<KeyOutlined />} onClick={() => openAccess(item)}>Manage Access</Button><Button size="small" danger onClick={() => void removeRole(item)}>Delete</Button></Space></footer>
      </article>)}</div>
    </AntCard>
  </section>

  const renderAudit = () => <section className="security-page-stack">
    {msg && <Alert className="security-message-alert" type={/unable|required|failed|cannot/i.test(msg) ? 'warning' : 'info'} showIcon message={msg} closable onClose={() => setMsg('')} />}
    <AntCard title="Audit trail" size="small" className="settings-panel settings-table-panel security-table-panel">
      <div className="component-table-head security-table-head"><div><b>Recent activity</b><span>Identity and operational activity from the audit log.</span></div></div>
      <DataTable view={directoryView} fillHeight rows={auditLogs} exportFileName="audit-log" columns={[{ key: 'time', label: 'Time', value: log => new Date(log.createdAt).toLocaleString() }, { key: 'userEmail', label: 'User', value: log => log.userEmail || 'System' }, { key: 'action', label: 'Action' }, { key: 'statusCode', label: 'Status' }, { key: 'path', label: 'Path' }]} />
    </AntCard>
  </section>

  return <section className={`security-module security-workspace security-workspace-${initialTab.toLowerCase()}`}>
    <PageHeaderPortal slot="security-client-controls">{initialTab === 'Users' && !clientScopedAdmin && <div className="security-header-client"><span>Client</span><PayrollScopeSelect ariaLabel="Security client" value={directoryClientId} onChange={value => selectDirectoryClient(String(value))} options={[
      { value: '', label: 'All clients', count: employees.filter(employee => employee.isActive).length },
      ...clients.map(client => ({ ...clientChoice(client), count: employees.filter(employee => employee.clientId === client.id && employee.isActive).length })),
    ]} /></div>}</PageHeaderPortal>
    <PageHeaderPortal slot="security-view-controls">{initialTab !== 'Roles' && <ViewMenu aria-label="Security list view" options={[{ label: 'Card view', value: 'Cards' }, { label: 'Table view', value: 'Table' }]} value={directoryView} onChange={value => setDirectoryView(value as RecruitmentView)} />}</PageHeaderPortal>
    <PageHeaderPortal slot="security-page-controls">{initialTab === 'Users' ? <Space className="security-header-actions" size={8} wrap>
      <Button className="settings-toolbar-secondary" icon={<DownloadOutlined />} disabled={!directoryClientId} title={directoryClientId ? 'Download client-wise template' : 'Select a client first'} onClick={downloadUserTemplate}>Template</Button>
      <label className={`settings-upload-action ${!userTemplateDownloaded || !directoryClientId ? 'disabled' : ''}`} title={!directoryClientId ? 'Select a client first' : userTemplateDownloaded ? 'Upload Excel or CSV' : 'Download template first'}><input type="file" disabled={!userTemplateDownloaded || !directoryClientId} accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => { void uploadUserImport(event.target.files?.[0] ?? null); event.currentTarget.value = '' }} /><UploadOutlined />Bulk upload</label>
      <Button className="settings-toolbar-secondary" icon={<ImportOutlined />} onClick={() => void openProvisionModal()}>Import Employees</Button>
      <Button type="primary" icon={<PlusOutlined />} onClick={openNewUser}>New user</Button>
    </Space> : initialTab === 'Roles' ? <Button type="primary" icon={<PlusOutlined />} onClick={openNewRole}>New role</Button> : null}</PageHeaderPortal>
    {initialTab === 'Users' && renderUsers()}
    {initialTab === 'Roles' && renderRoles()}
    {initialTab === 'Audit' && renderAudit()}
    {renderUserDrawer()}
    {renderRoleDrawer()}
    {renderAccessDrawer()}
    {renderProvisionModal()}
    {renderRoleCopyModal()}
    <BulkUploadPreviewModal preview={userImportPreview} importing={userImporting} onCancel={() => { setUserImportPreview(emptyBulkUploadPreview); setUserImportData(null) }} onConfirm={preview => void confirmUserImport(preview)} />
    <BulkUploadProgressModal open={userUpload.open} title="Security user bulk upload" state={userUpload.state} percent={userUpload.percent} summary={userUpload.summary} onClose={() => setUserUpload(current => ({ ...current, open: false }))} />
  </section>
}
