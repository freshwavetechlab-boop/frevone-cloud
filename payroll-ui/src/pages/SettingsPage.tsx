import { clientChoice, clientSelectProps } from '../components/ClientOption'
import { usePayrollAgenticPage } from '../components/agentic/PayrollAgenticBridge'
import { useEffect, useId, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Dispatch, FormEvent, ReactNode, SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { CopyOutlined, DownloadOutlined, EyeOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, Button, Card as AntCard, Checkbox as AntCheckbox, Col, Divider, Drawer, Form, Input, Modal, Row, Select as AntSelect, Space, Tag } from 'antd'
import BulkUploadPreviewModal, { emptyBulkUploadPreview, type BulkUploadPreviewState } from '../components/BulkUploadPreviewModal'
import BulkUploadProgressModal, { type BulkUploadState, type BulkUploadSummary } from '../components/BulkUploadProgressModal'
import DataTable from '../components/DataTable'
import FileDropZone from '../components/FileDropZone'
import { Card, Chk, F, Sel } from '../components/FormPrimitives'
import PageTabs from '../components/PageTabs'
import SalaryTemplateDesigner from '../components/SalaryTemplateDesigner'
import LocationSalaryRulesEditor from '../components/LocationSalaryRulesEditor'
import WorkLocationSalaryCategory, { salaryCityCategoryLabel } from '../components/WorkLocationSalaryCategory'
import SalaryComponentEditor from '../components/SalaryComponentEditor'
import ExcelPayslipDesignEditor from '../components/ExcelPayslipDesignEditor'
import { LegacyPayslipSample, SavedPayslipDesignSample } from '../components/PayslipTemplatePreview'
import PayslipTemplateCopyDialog from '../components/PayslipTemplateCopyDialog'
import PayrollSimulation from '../components/PayrollSimulation'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import PageFooterPortal from '../components/layout/PageFooterPortal'
import { salaryTemplateClientIds } from '../utils/salaryTemplateContext'
import './PayslipSetup.css'
import SearchSelect from '../components/SearchSelect'
import { excelPayslipTheme, newestClientExcelPayslip } from '../utils/payslipDesign'
import type { PayslipDesignTemplate, SavedPayslipDesign } from '../services/payslipService'
import { getJsonResult, type ApiResult } from '../services/apiClient'
import { calculationChoices, validateSalaryComponent } from '../utils/salaryComponentConfig'
import TaxEngineManager from '../components/TaxEngineManager'
import PfPolicyVersions from '../components/PfPolicyVersions'
import NotificationSettings from '../components/NotificationSettings'
import AiIntegrationSettings from '../components/AiIntegrationSettings'
import ScheduledJobsManager from '../components/ScheduledJobsManager'
import TravelExpensePolicySettings from '../components/TravelExpensePolicySettings'
import AttachmentSettings from '../components/AttachmentSettings'
import { useToast, type ToastType } from '../components/ToastProvider'
import { useAuthSession } from '../components/AuthGate'
import { billingOnlySettings } from '../utils/workspaceAccess'
import { client0, component0, drop0, dropTypes, location0, org0, payslip0, settingsMenus, setup0, structure0, workWeekOptions, workWeekPatternConfigs } from '../data/payrollDefaults'
import { getClients, getClientsResult, getSettingsEmployeeReferences, getSettingsEmployeeReferencesResult, type SettingsEmployeeReference } from '../services/payrollService'
import { getAttendanceGroups } from '../services/leaveAttendanceService'
import { getClientBillingAdvanced, getClientBillingConfigurations, getClientBillingImportJob, getClientBillingModule, getClientImportJob, getDropdownImportJob, getDropdowns, getOrganization, getSalaryComponentImportJob, getSalaryTemplateImportJob, getSetup, getWorkLocationImportJob, getWorkLocationsResult, saveClient as persistClient, saveClientBillingAdvancedLine, saveClientBillingConfiguration, saveClientBillingModule, saveDropdown, saveOrganization, saveSetup, saveWorkLocation, startClientBillingImport, startClientImport, startDropdownImport, startSalaryComponentImport, startSalaryTemplateImport, startWorkLocationImport, type BulkImportStatus } from '../services/settingsService'
import type { AttendanceGroup, Client, ClientBillingConfiguration, ClientBillingCostRuleHeader, ClientBillingCostRuleLine, ClientBillingRateCardType, ClientBillingRateType, Component, Drop, Org, ProfessionalTaxSlab, Setup, Structure, StructureLine, WorkLocation } from '../types/payroll'
import { mergeSalaryTemplateDraftComponents } from '../utils/salaryTemplateDraftComponents'
import { salaryTemplatesForVisibleClients } from '../utils/employeeSalaryTemplate'
import { createClientSalaryTemplate, saveSalaryComponent, updateClientSalaryTemplate } from '../services/settingsService'
import { isSelectedClientUser } from '../utils/clientAccess'
import { parseImportPreviewFile, parseImportPreviewSheets, validateImportPreview, type ImportPreviewData, type ImportPreviewIssue, type ImportPreviewRules } from '../utils/importPreview'
import { downloadXlsx } from '../utils/xlsx'
import { previewToXlsxFile } from '../utils/previewFile'

type SettingsTab = (typeof settingsMenus)[number]
type OrganizationTab = 'Organization' | 'Tax' | 'EPF' | 'ESI' | 'Professional Tax' | 'Labour Welfare Fund'
const organizationTabs = ['Organization', 'Tax', 'EPF', 'ESI', 'Professional Tax', 'Labour Welfare Fund'] as const
const statutoryTabs = ['Income Tax Rules', 'Professional Tax', 'PF Policy Versions'] as const
type StatutoryTab = (typeof statutoryTabs)[number]
const componentTabs = ['Earning', 'Deduction', 'Reimbursement', 'Benefit', 'Correction'] as const
type ComponentCategory = (typeof componentTabs)[number]
const componentRoleOptions = ['Regular Earning', 'Regular Deduction', 'Statutory Deduction', 'Employer Contribution', 'Employer Benefit', 'Reimbursement', 'Variable Pay', 'Arrear / Correction', 'Recovery'] as const
const statutoryTypeOptions = ['None', 'TDS', 'Professional Tax', 'PF Employee', 'PF Employer', 'VPF', 'EPS', 'ESI Employee', 'ESI Employer', 'LWF Employee', 'LWF Employer', 'NPS Employee', 'NPS Employer', 'Workmen Compensation'] as const
const defaultComponentRole = (category: string) => category === 'Deduction' ? 'Regular Deduction' : category === 'Reimbursement' ? 'Reimbursement' : category === 'Benefit' ? 'Employer Benefit' : category === 'Correction' ? 'Arrear / Correction' : 'Regular Earning'
const newComponentClassification = (category: string) => ({
  category, componentRole: defaultComponentRole(category),
  statutoryType: 'None', taxable: category === 'Earning', proRata: category === 'Earning',
})
const ptSlab0: ProfessionalTaxSlab = { id: 0, state: '', salaryFrom: '0', salaryTo: '', deductionAmount: '', effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: '', gender: 'All', notes: '', active: true }
const calculationOptions = calculationChoices.map(item => item.value)
const settingsSetup0: Setup = setup0
const newExcelPayslipDraft = (clientId = '') => ({ ...payslip0, clientId, name: 'Excel Payslip', theme: excelPayslipTheme, showYtd: false })
const billingRateCardTypes: ClientBillingRateCardType[] = ['All', 'Service Charge', 'Reimbursement', 'Bonus', 'Statutory Compliance Charges']
const billingRateTypes: ClientBillingRateType[] = ['Percentage', 'Fixed']
const billing0: ClientBillingConfiguration = { id: 0, clientId: 0, clientName: '', workLocationId: null, workLocationName: '', rateCardType: 'All', rateType: 'Percentage', value: 0, taxInclusive: false, gstRatePercent: 18, effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: null, isActive: true }
const billingAdvancedLine0: ClientBillingCostRuleLine = { id: 0, headerId: 0, ruleName: '', lineType: 'Component Category', matchValue: 'Earning', billingTreatment: 'Bill Actual', baseType: 'Processed Amount', rateType: 'Actual', rateValue: 0, taxApplicable: true, commissionApplicable: true, displayGroup: 'Salary', sortOrder: 100, isActive: true }
const billingImportHeaders = ['Client Id', 'Work Location Id', 'Rate Card Type', 'Rate Type', 'Value', 'Tax Basis', 'GST Rate %', 'Effective From', 'Effective To', 'Active']
const clientImportHeaders = ['Client Name', 'Code', 'Contact Person', 'Email', 'Phone', 'Address', 'Active']
const workLocationImportHeaders = ['Client Id', 'Location Name', 'Address', 'State', 'City', 'PIN', 'GST Number', 'Primary', 'Active']
const dropdownImportHeaders = ['Master Type', 'Value', 'Client Id', 'State', 'Active', 'Config Json']
const salaryComponentImportHeaders = ['Code', 'Category', 'Name', 'Component Type', 'Component Role', 'Statutory Type', 'Pay Type', 'Calculation Type', 'Value', 'Formula', 'Base Component', 'Taxable', 'Part Of CTC', 'Pro Rata', 'FBP', 'Restrict FBP', 'EPF', 'ESI', 'Recurring', 'Scheduled', 'Investment Type', 'Correction Of', 'Priority', 'Active']
const salaryTemplateImportHeaders = ['Client Ids', 'Template Name', 'Annual CTC', 'Active', 'Component Code', 'Value']
const clientPreviewRules: ImportPreviewRules = {
  required: ['Client Name'],
  unique: [['Client Name'], ['Code']],
  booleans: ['Active'],
  custom: (row, rowNumber) => row.Email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.Email) ? [{ rowNumber, column: 'Email', message: 'Email must be valid.' }] : []
}
const workLocationPreviewRules: ImportPreviewRules = { required: ['Client Id', 'Location Name'], unique: [['Client Id', 'Location Name']], booleans: ['Primary', 'Active'] }
const dropdownPreviewRules: ImportPreviewRules = { required: ['Master Type', 'Value'], unique: [['Master Type', 'Client Id', 'State', 'Value']], booleans: ['Active'], enums: { 'Master Type': [...dropTypes] } }
const salaryComponentPreviewRules: ImportPreviewRules = { required: ['Code', 'Category', 'Name', 'Calculation Type'], unique: [['Code']], booleans: ['Taxable', 'Part Of CTC', 'Pro Rata', 'FBP', 'Restrict FBP', 'ESI', 'Recurring', 'Scheduled', 'Active'], numbers: ['Priority'], enums: { Category: [...componentTabs], 'Component Role': [...componentRoleOptions], 'Statutory Type': [...statutoryTypeOptions], 'Calculation Type': [...calculationOptions], 'Pay Type': ['Fixed Pay', 'Variable Pay'], EPF: ['Never', 'Always', 'Only if employee is PF eligible'] } }
const salaryTemplatePreviewRules: ImportPreviewRules = { required: ['Client Ids', 'Template Name', 'Component Code'], unique: [['Client Ids', 'Template Name', 'Component Code']], booleans: ['Active'], numbers: ['Annual CTC'] }
const billingPreviewRules: ImportPreviewRules = { required: ['Client Id', 'Rate Card Type', 'Rate Type', 'Value', 'Effective From'], unique: [['Client Id', 'Work Location Id', 'Rate Card Type', 'Rate Type', 'Effective From']], booleans: ['Active'], numbers: ['Value', 'GST Rate %'], dates: ['Effective From', 'Effective To'], enums: { 'Rate Card Type': [...billingRateCardTypes], 'Rate Type': [...billingRateTypes], 'Tax Basis': ['Excluding', 'Inclusive'] } }
const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms))
const clientScopedDropdownTypes = new Set(['Employee Grade', 'Travel Type'])
const isClientScopedDropdown = (type: string) => clientScopedDropdownTypes.has(type)
const dropdownSheetHeaders = (type: string) => isClientScopedDropdown(type) ? ['Client Id', 'Value', 'Active'] : type === 'City' ? ['State', 'Value', 'Active'] : type === 'Work Week' ? ['Value', 'Active', 'Working Days', 'Off Saturdays'] : ['Value', 'Active']
const dropdownSheetExample = (type: string, clientId = '1') => isClientScopedDropdown(type) ? [clientId, type === 'Travel Type' ? 'Domestic official travel' : 'G1', 'TRUE'] : type === 'City' ? ['Delhi', 'New Delhi', 'TRUE'] : type === 'Work Week' ? ['Monday - Saturday with 1st-4th Saturdays off', 'TRUE', 'Mon, Tue, Wed, Thu, Fri, Sat', '1st, 2nd, 3rd, 4th'] : [type === 'State' ? 'Delhi' : type === 'Business Unit' ? 'Corporate' : type === 'Department' ? 'Finance' : type === 'Designation' ? 'Manager' : type === 'Employment Type' ? 'Full Time' : type === 'Cost Center' ? 'CC-001' : 'Head Office', 'TRUE']
const dropdownWorkWeekReferenceRows = [
  ['', '', '', ''],
  ['Work Week Examples', '', '', ''],
  ['Pattern', 'Working Days', 'Off Saturdays', 'Result'],
  ['Monday - Friday', 'Mon, Tue, Wed, Thu, Fri', '', 'Saturday and Sunday off'],
  ['Monday - Saturday', 'Mon, Tue, Wed, Thu, Fri, Sat', '', 'Only Sunday off'],
  ['Second Saturday + Sunday off', 'Mon, Tue, Wed, Thu, Fri, Sat', '2nd', 'Sunday and 2nd Saturday off'],
  ['Second & Fourth Saturday + Sunday off', 'Mon, Tue, Wed, Thu, Fri, Sat', '2nd, 4th', 'Sunday, 2nd Saturday, and 4th Saturday off'],
  ['Friday off', 'Sun, Mon, Tue, Wed, Thu, Sat', '', 'Only Friday off'],
  ['Friday-Saturday off', 'Sun, Mon, Tue, Wed, Thu', '', 'Friday and Saturday off']
]
type SettingsBulkUpload = { open: boolean; state: BulkUploadState; percent: number; summary: BulkUploadSummary }
type ImportStart = (file: File) => Promise<{ ok: boolean; data: BulkImportStatus; error: string; status: number }>
type ImportStatus = (jobId: string) => Promise<BulkImportStatus>
// Never convert saved calculation types or clear hidden flags during an unrelated edit.
const normalizeComponentForUi = (row: Component): Component => ({ ...row })

const unique = (items: string[]) => Array.from(new Set(items.map(item => item.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
const plural = (count: number, label: string) => `${count} ${label}${count === 1 ? '' : 's'}`
const countLink = (count: number, label: string) => count ? plural(count, label) : ''
const namedLink = (label: string, names: string[]) => {
  const clean = unique(names)
  if (!clean.length) return ''
  return `${label}: ${clean.slice(0, 3).join(', ')}${clean.length > 3 ? ` +${clean.length - 3} more` : ''}`
}
const cityType = (state: string) => `City:${state}`
const isCityType = (type: string) => type.startsWith('City:')
const cityState = (type: string) => isCityType(type) ? type.slice(5) : ''
const refId = (value: string | number | null | undefined) => String(value ?? '').split(':')[0]
const refIds = (value: string | number | null | undefined) => unique(String(value ?? '').split(/[;,|]/).map(item => refId(item)).filter(Boolean))
const importNorm = (value: string) => value.replace(/[\s_-]/g, '').toLowerCase()
const dropdownTypeFromSheet = (name: string) => dropTypes.find(type => importNorm(type) === importNorm(name) || importNorm(`${type}s`) === importNorm(name)) ?? ''
const previewCell = (headers: string[], row: string[], name: string) => {
  const index = headers.findIndex(header => importNorm(header) === importNorm(name))
  return index >= 0 && index < row.length ? row[index].trim() : ''
}
const parseWorkWeekNumberList = (text: string, aliases: Record<string, number>) => unique(text.split(/[,;|/]+/).map(item => item.trim()).filter(Boolean).map(item => {
  const key = importNorm(item.replace(/\d+(st|nd|rd|th)/i, match => match.replace(/\D/g, '')))
  return String(aliases[key] ?? aliases[importNorm(item)] ?? '')
})).map(Number).filter(Number.isFinite)
const buildWorkWeekConfigJson = (workingDaysText: string, offSaturdaysText: string) => {
  const dayAliases: Record<string, number> = { sun: 0, sunday: 0, '0': 0, mon: 1, monday: 1, '1': 1, tue: 2, tuesday: 2, '2': 2, wed: 3, wednesday: 3, '3': 3, thu: 4, thursday: 4, '4': 4, fri: 5, friday: 5, '5': 5, sat: 6, saturday: 6, '6': 6 }
  const satAliases: Record<string, number> = { first: 1, '1st': 1, '1': 1, second: 2, '2nd': 2, '2': 2, third: 3, '3rd': 3, '3': 3, fourth: 4, '4th': 4, '4': 4, fifth: 5, '5th': 5, '5': 5 }
  const workingDays = parseWorkWeekNumberList(workingDaysText, dayAliases).filter(day => day >= 0 && day <= 6)
  const offSaturdays = parseWorkWeekNumberList(offSaturdaysText, satAliases).filter(item => item >= 1 && item <= 5)
  return workingDays.length ? JSON.stringify({ workingDays, offSaturdays }) : ''
}
const validateWorkWeekJson = (text: string) => {
  if (!text.trim()) return 'Work Week requires Working Days or Config Json.'
  try {
    const json = JSON.parse(text) as { workingDays?: unknown; offSaturdays?: unknown }
    const validNumbers = (items: unknown[], min: number, max: number) => items.every(item => Number.isInteger(Number(item)) && Number(item) >= min && Number(item) <= max)
    if (!Array.isArray(json.workingDays) || !json.workingDays.length || !validNumbers(json.workingDays, 0, 6)) return 'Config Json workingDays must be an array with values 0-6.'
    if (!Array.isArray(json.offSaturdays) || !validNumbers(json.offSaturdays, 1, 5)) return 'Config Json offSaturdays must be an array with values 1-5.'
    return ''
  } catch {
    return 'Config Json must be valid JSON.'
  }
}
type WorkWeekConfig = { workingDays: number[]; offSaturdays: number[] }
const weekDayOptions = [{ value: 0, label: 'Sun' }, { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' }, { value: 4, label: 'Thu' }, { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' }]
const saturdayOptions = [{ value: 1, label: '1st' }, { value: 2, label: '2nd' }, { value: 3, label: '3rd' }, { value: 4, label: '4th' }, { value: 5, label: '5th' }]
const defaultWorkWeekConfig: WorkWeekConfig = { workingDays: [1, 2, 3, 4, 5], offSaturdays: [] }
const workWeekPresetConfigs: Record<string, WorkWeekConfig> = {
  ...Object.fromEntries(workWeekPatternConfigs.map(item => [item.value, item.config])),
  'Monday - Friday': { workingDays: [1, 2, 3, 4, 5], offSaturdays: [] },
  'Monday - Saturday': { workingDays: [1, 2, 3, 4, 5, 6], offSaturdays: [] },
  'All days': { workingDays: [0, 1, 2, 3, 4, 5, 6], offSaturdays: [] },
  'Only 2nd Saturday off': { workingDays: [1, 2, 3, 4, 5, 6], offSaturdays: [2] },
  'Sunday + 2nd Saturday off': { workingDays: [1, 2, 3, 4, 5, 6], offSaturdays: [2] },
  'Sunday + 2nd/4th Saturday off': { workingDays: [1, 2, 3, 4, 5, 6], offSaturdays: [2, 4] }
}
const normalizeWorkWeekConfig = (config: WorkWeekConfig): WorkWeekConfig => ({ workingDays: unique(config.workingDays.map(String)).map(Number).filter(day => day >= 0 && day <= 6), offSaturdays: unique(config.offSaturdays.map(String)).map(Number).filter(day => day >= 1 && day <= 5) })
const parseWorkWeekConfig = (drop: Drop): WorkWeekConfig => {
  if (drop.configJson) {
    try { return normalizeWorkWeekConfig(JSON.parse(drop.configJson) as WorkWeekConfig) } catch { /* ignore invalid legacy config */ }
  }
  return workWeekPresetConfigs[drop.value] ?? defaultWorkWeekConfig
}
const workWeekLabel = (config: WorkWeekConfig) => {
  const normalized = normalizeWorkWeekConfig(config)
  const canonical = workWeekPatternConfigs.find(item => {
    const itemConfig = normalizeWorkWeekConfig(item.config)
    return itemConfig.workingDays.join(',') === normalized.workingDays.join(',') && itemConfig.offSaturdays.join(',') === normalized.offSaturdays.join(',')
  })
  if (canonical) return canonical.value
  const weeklyOffDays = weekDayOptions.filter(day => !normalized.workingDays.includes(day.value)).map(day => day.label)
  const saturdayOffText = normalized.workingDays.includes(6) && normalized.offSaturdays.length
    ? `${normalized.offSaturdays.map(item => saturdayOptions.find(option => option.value === item)?.label).filter(Boolean).join('/')} Saturday off`
    : ''
  return [weeklyOffDays.length ? `${weeklyOffDays.join(', ')} off` : '', saturdayOffText].filter(Boolean).join('; ') || 'No weekly off'
}
const workWeekPayload = (config: WorkWeekConfig) => {
  const normalized = normalizeWorkWeekConfig(config)
  return { value: workWeekLabel(normalized), configJson: JSON.stringify(normalized) }
}

export default function SettingsPage({ tab, onMessage }: { tab: SettingsTab; onMessage: (message: string) => void }) {
  const settingsFormId = useId()
  const session = useAuthSession()
  const [searchParams] = useSearchParams()
  const requestedPayslipClientId = Number(searchParams.get('clientId')) || 0
  const clientScopedAdmin = Boolean(session?.user.clientId && !session.user.permissions.includes('settings.manage'))
  const canCreateSharedSalaryMaster = !!session?.user.permissions.includes('settings.manage') && !isSelectedClientUser(session.user) && !isSelectedClientUser(session.originalUser)
  const payslipFixedClientId = clientScopedAdmin || isSelectedClientUser(session?.originalUser) ? Number(session?.user.clientId) || 0 : 0
  const toast = useToast()
  const [org, setOrg] = useState(org0), [setup, setSetup] = useState(settingsSetup0), [clients, setClients] = useState<Client[]>([]), [client, setClient] = useState(client0)
  const [locations, setLocations] = useState<WorkLocation[]>([]), [location, setLocation] = useState(location0), [drops, setDrops] = useState<Drop[]>([]), [drop, setDrop] = useState(drop0)
  const requestedLocationClient = clients.find(item => item.id === Number(searchParams.get('clientId')))
  const newLocation = { ...location0, clientId: clientScopedAdmin ? Number(session?.user.clientId) : requestedLocationClient?.id || Number(searchParams.get('clientId')) || 0, clientName: requestedLocationClient?.name || '' }
  const [employees, setEmployees] = useState<SettingsEmployeeReference[]>([]), [attendanceGroups, setAttendanceGroups] = useState<AttendanceGroup[]>([])
  const [employeeReferencesLoaded, setEmployeeReferencesLoaded] = useState(false)
  const [component, setComponent] = useState(component0), [structure, setStructure] = useState(structure0), [payslip, setPayslip] = useState(() => newExcelPayslipDraft()), [componentTab, setComponentTab] = useState<ComponentCategory>('Earning')
  usePayrollAgenticPage({ enabled: tab !== 'Salary Templates', clientId: payslipFixedClientId || Number(structure.clientId) || requestedPayslipClientId, task: tab === 'Salary Components' ? 'components' : tab === 'Work Locations' ? 'work-locations' : 'templates', refresh: () => { void load() } })
  const [billingEnabled, setBillingEnabled] = useState(false), [billingRows, setBillingRows] = useState<ClientBillingConfiguration[]>([]), [billingRow, setBillingRow] = useState<ClientBillingConfiguration>(billing0), [billingDrawerOpen, setBillingDrawerOpen] = useState(false)
  const [billingAdvancedEnabled, setBillingAdvancedEnabled] = useState(false), [billingAdvancedHeaders, setBillingAdvancedHeaders] = useState<ClientBillingCostRuleHeader[]>([]), [billingAdvancedLines, setBillingAdvancedLines] = useState<ClientBillingCostRuleLine[]>([]), [billingAdvancedLine, setBillingAdvancedLine] = useState<ClientBillingCostRuleLine>(billingAdvancedLine0), [billingAdvancedLineDrawerOpen, setBillingAdvancedLineDrawerOpen] = useState(false)
  const [billingGuideOpen, setBillingGuideOpen] = useState(false)
  const [billingTemplateDownloaded, setBillingTemplateDownloaded] = useState(false)
  const [billingUpload, setBillingUpload] = useState<SettingsBulkUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [organizationTab, setOrganizationTab] = useState<OrganizationTab>('Organization')
  const [statutoryTab, setStatutoryTab] = useState<StatutoryTab>('Income Tax Rules')
  const [ptSlab, setPtSlab] = useState<ProfessionalTaxSlab>(ptSlab0)
  const [componentEditor, setComponentEditor] = useState<{ onCreated?: (saved: Component) => void } | null>(null)
  const [componentTemplateDownloaded, setComponentTemplateDownloaded] = useState(false)
  const [componentUpload, setComponentUpload] = useState<SettingsBulkUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [salaryTemplateDownloaded, setSalaryTemplateDownloaded] = useState(false)
  const [salaryTemplateUpload, setSalaryTemplateUpload] = useState<SettingsBulkUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [clientDrawerOpen, setClientDrawerOpen] = useState(false)
  const [clientTemplateDownloaded, setClientTemplateDownloaded] = useState(false)
  const [clientUpload, setClientUpload] = useState<SettingsBulkUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [locationDrawerOpen, setLocationDrawerOpen] = useState(false)
  const [locationRulesTarget, setLocationRulesTarget] = useState<{ clientId: number; workLocationId?: number; componentIds?: string[]; templateLines?: StructureLine[]; templateId?: string } | null>(null)
  const [locationRulesDirty, setLocationRulesDirty] = useState(false)
  const [locationRulesSaving, setLocationRulesSaving] = useState(false)
  const [locationTemplateDownloaded, setLocationTemplateDownloaded] = useState(false)
  const [locationUpload, setLocationUpload] = useState<SettingsBulkUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [dropDrawerOpen, setDropDrawerOpen] = useState(false)
  const [dropTemplateDownloaded, setDropTemplateDownloaded] = useState(false)
  const [dropUpload, setDropUpload] = useState<SettingsBulkUpload>({ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } })
  const [componentSaving, setComponentSaving] = useState(false)
  const [templateSaving, setTemplateSaving] = useState(false)
  const [payslipSaving, setPayslipSaving] = useState(false)
  const [payslipReady, setPayslipReady] = useState(false)
  const [payslipDesignRevision, setPayslipDesignRevision] = useState(0)
  const [payslipCopyDialog, setPayslipCopyDialog] = useState<{ sourceId?: number } | null>(null)
  const [payslipCopySeed, setPayslipCopySeed] = useState<SavedPayslipDesign | null>(null)
  const [previewPayslipId, setPreviewPayslipId] = useState<number | null>(null)
  const [legacyPayslipSimulationOpen, setLegacyPayslipSimulationOpen] = useState(false)
  const [legacyPayslipSalaryId, setLegacyPayslipSalaryId] = useState('')
  const [saving, setSaving] = useState(false)
  const [dropState, setDropState] = useState('')
  const [bulkPreview, setBulkPreview] = useState<BulkUploadPreviewState>(emptyBulkUploadPreview)
  const [bulkPreviewImporting, setBulkPreviewImporting] = useState(false)
  const [bulkPreviewConfirm, setBulkPreviewConfirm] = useState<((preview: BulkUploadPreviewState) => Promise<void>) | null>(null)
  const isErrorMessage = (message: string) => /error|unable|failed|required|resolve|select|invalid|must|cannot|some/i.test(message)

  const managesOwnData = ['Travel & Expense Policies', 'Attachments', 'Notifications', 'AI Integration', 'Scheduled Jobs'].includes(tab)
  const loadGroup = managesOwnData ? 'Standalone' : tab === 'Salary Templates' || tab === 'Payslip Templates' ? tab : 'General'
  const dataScope = JSON.stringify([loadGroup, session?.user.id, session?.user.clientId, clientScopedAdmin])
  const loadVersion = useRef(0)
  const [loadedScope, setLoadedScope] = useState('')
  const [loadError, setLoadError] = useState('')
  const load = async () => {
    const version = ++loadVersion.current
    setLoadError('')
    if (tab === 'Payslip Templates' || managesOwnData) return
    const masterReadFailed = (clientResult: ApiResult<Client[]>, locationResult: ApiResult<WorkLocation[]>) => {
      const error = !clientResult.ok ? clientResult.error || 'Unable to load clients.'
        : !locationResult.ok ? locationResult.error || 'Unable to load work locations.' : ''
      if (!error) return false
      setLoadedScope('')
      setLoadError(error)
      return true
    }
    if (tab === 'Salary Templates') {
      const [setupResult, clientResult, locationResult, references] = await Promise.all([
        getJsonResult<Setup | null>('/api/setup', null, { toast: false }), getClientsResult(true), getWorkLocationsResult(), getSettingsEmployeeReferencesResult(),
      ])
      if (version !== loadVersion.current) return
      if (!setupResult.ok || !setupResult.data) { setLoadedScope(''); setLoadError(setupResult.error || 'Unable to load salary templates.'); return }
      if (masterReadFailed(clientResult, locationResult)) return
      const clientRows = clientResult.data, locationRows = locationResult.data
      const rawSetup = setupResult.data
      setSetup({ ...settingsSetup0, ...rawSetup, salaryComponents: (rawSetup.salaryComponents ?? []).map(normalizeComponentForUi), salaryStructures: rawSetup.salaryStructures ?? [], payslipTemplates: rawSetup.payslipTemplates ?? [] })
      setClients(clientRows)
      setLocations(locationRows.filter(row => row.isActive && clientRows.some(client => client.id === row.clientId)))
      setEmployees(references.ok ? references.data : [])
      setEmployeeReferencesLoaded(references.ok)
      if (clientScopedAdmin) setStructure(current => ({ ...current, clientId: String(session?.user.clientId) }))
      setLoadedScope(dataScope)
      return
    }
    if (billingOnlySettings(session?.user.permissions ?? [])) {
      const [clientResult, locationResult, billingModule, billingConfigs, billingAdvanced] = await Promise.all([getClientsResult(true), getWorkLocationsResult(), getClientBillingModule(), getClientBillingConfigurations(), getClientBillingAdvanced()])
      if (version !== loadVersion.current) return
      if (masterReadFailed(clientResult, locationResult)) return
      const clientRows = clientResult.data, locationRows = locationResult.data
      setLoadedScope(dataScope)
      setClients(clientRows)
      setLocations(locationRows.filter(location => location.isActive && clientRows.some(client => client.id === location.clientId)).map(location => ({ ...location0, ...location })))
      setBillingEnabled(billingModule.isEnabled)
      setBillingAdvancedEnabled(Boolean(billingModule.advancedCostingEnabled))
      setBillingRows(billingConfigs.map(row => ({ ...billing0, ...row, effectiveFrom: String(row.effectiveFrom).slice(0, 10), effectiveTo: row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : null })))
      setBillingAdvancedHeaders(billingAdvanced.headers.map(row => ({ ...row, effectiveFrom: String(row.effectiveFrom).slice(0, 10), effectiveTo: row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : null })))
      setBillingAdvancedLines(billingAdvanced.lines)
      return
    }
    if (clientScopedAdmin) {
      const [rawSetup, clientResult, locationResult] = await Promise.all([getSetup(settingsSetup0), getClientsResult(true), getWorkLocationsResult()])
      if (version !== loadVersion.current) return
      if (masterReadFailed(clientResult, locationResult)) return
      const clientRows = clientResult.data, locationRows = locationResult.data
      setLoadedScope(dataScope)
      setSetup({ ...settingsSetup0, ...rawSetup, tax: { ...setup0.tax, ...rawSetup.tax, clientSettings: rawSetup.tax?.clientSettings ?? [] }, schedule: { ...setup0.schedule, ...rawSetup.schedule }, statutory: { ...setup0.statutory, ...rawSetup.statutory }, salaryComponents: (rawSetup.salaryComponents ?? []).map(normalizeComponentForUi), salaryStructures: rawSetup.salaryStructures ?? [], payslipTemplates: rawSetup.payslipTemplates ?? [] })
      setClients(clientRows)
      setLocations(locationRows.filter(row => row.isActive))
      const scopedId = String(session?.user.clientId || clientRows[0]?.id || '')
      setStructure(current => ({ ...current, clientId: scopedId }))
      setPayslip(current => ({ ...current, clientId: scopedId }))
      return
    }
    const [organization, rawSetup, clientResult, locationResult, dropdownRows, employeeRows, groupRows, billingModule, billingConfigs, billingAdvanced] = await Promise.all([getOrganization(org0), getSetup(settingsSetup0), getClientsResult(), getWorkLocationsResult(), getDropdowns(), getSettingsEmployeeReferences(), getAttendanceGroups(), getClientBillingModule(), getClientBillingConfigurations(), getClientBillingAdvanced()])
    if (version !== loadVersion.current) return
    if (masterReadFailed(clientResult, locationResult)) return
    const clientRows = clientResult.data, locationRows = locationResult.data
    setLoadedScope(dataScope)
    setOrg({ ...org0, ...organization, pan: organization.pan || rawSetup.tax?.pan || '', tanNumber: organization.tanNumber || rawSetup.tax?.tan || '', professionalTaxNumber: organization.professionalTaxNumber || rawSetup.statutory?.ptNumber || '' })
    setSetup({ ...settingsSetup0, ...rawSetup, tax: { ...setup0.tax, ...rawSetup.tax, clientSettings: rawSetup.tax?.clientSettings ?? setup0.tax.clientSettings, slabs: rawSetup.tax?.slabs ?? setup0.tax.slabs, surcharges: rawSetup.tax?.surcharges ?? setup0.tax.surcharges, finalAdjustments: rawSetup.tax?.finalAdjustments ?? setup0.tax.finalAdjustments, declarationSections: rawSetup.tax?.declarationSections ?? setup0.tax.declarationSections }, schedule: { ...setup0.schedule, ...rawSetup.schedule }, statutory: { ...setup0.statutory, ...rawSetup.statutory }, salaryComponents: (rawSetup.salaryComponents ?? []).map(normalizeComponentForUi), salaryStructures: rawSetup.salaryStructures ?? [], payslipTemplates: rawSetup.payslipTemplates ?? [] })
    setClients(clientRows)
    setLocations(locationRows.filter(location => location.isActive && clientRows.some(client => client.id === location.clientId)).map(location => ({ ...location0, ...location })))
    setDrops(dropdownRows.map(item => ({ ...drop0, ...item })))
    setEmployees(employeeRows)
    setAttendanceGroups(groupRows)
    setBillingEnabled(billingModule.isEnabled)
    setBillingAdvancedEnabled(Boolean(billingModule.advancedCostingEnabled))
    setBillingRows(billingConfigs.map(row => ({ ...billing0, ...row, effectiveFrom: String(row.effectiveFrom).slice(0, 10), effectiveTo: row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : null })))
    setBillingAdvancedHeaders(billingAdvanced.headers.map(row => ({ ...row, effectiveFrom: String(row.effectiveFrom).slice(0, 10), effectiveTo: row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : null })))
    setBillingAdvancedLines(billingAdvanced.lines)
  }

  useEffect(() => {
    setLoadedScope('')
    void load()
    return () => { loadVersion.current++ }
    // Reload only when switching data requirements or client scope, not for each general tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataScope])
  useEffect(() => {
    if (tab !== 'Payslip Templates') return
    let active = true
    // Prevent a stale/default setup from being saved while this scope reloads.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPayslipReady(false)
    setPayslipCopySeed(null)
    setPayslipCopyDialog(null)
    void Promise.all([getOrganization(org0), getJsonResult<Setup | null>('/api/setup', null, { toast: false }), getClients(true)]).then(([organization, result, clientRows]) => {
      if (!active) return
      if (!result.ok || !result.data) { toast(result.error || 'Unable to load payslip settings. Refresh before saving.', 'error'); return }
      const rawSetup = result.data
      setOrg({ ...org0, ...organization })
      setSetup(current => ({ ...current, ...rawSetup, payslipTemplates: rawSetup.payslipTemplates ?? [], salaryComponents: (rawSetup.salaryComponents ?? []).map(normalizeComponentForUi), salaryStructures: rawSetup.salaryStructures ?? [] }))
      setClients(clientRows)
      const selectedClient = payslipFixedClientId || (clientRows.some(client => client.id === requestedPayslipClientId) ? requestedPayslipClientId : 0)
      if (selectedClient > 0) setPayslip(current => current.id > 0 && Number(refId(current.clientId)) === selectedClient ? current : newestClientExcelPayslip(rawSetup.payslipTemplates ?? [], selectedClient) ?? newExcelPayslipDraft(String(selectedClient)))
      setPayslipReady(true)
    })
    return () => { active = false }
    // Toast identity changes with the shared provider; loading is keyed to page and scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, clientScopedAdmin, session?.user.clientId, payslipFixedClientId, requestedPayslipClientId])
  const o = <K extends keyof Org>(key: K, value: Org[K]) => setOrg(current => ({ ...current, [key]: value }))
  const u = <S extends keyof Setup, K extends keyof Setup[S]>(section: S, key: K, value: Setup[S][K]) => setSetup(current => ({ ...current, [section]: { ...current[section], [key]: value } }))
  const setPtSlabField = <K extends keyof ProfessionalTaxSlab>(key: K, value: ProfessionalTaxSlab[K]) => setPtSlab(current => ({ ...current, [key]: value }))
  const savePtSlab = () => {
    if (!ptSlab.state || !ptSlab.deductionAmount) return
    const row = { ...ptSlab, id: ptSlab.id || Date.now() }
    setSetup(current => ({ ...current, statutory: { ...current.statutory, ptStateSlabs: [...(current.statutory.ptStateSlabs ?? []).filter(item => item.id !== row.id), row] } }))
    setPtSlab(ptSlab0)
    notify('Click Save settings to persist Professional Tax slabs.', 'info')
  }
  const removePtSlab = (row: ProfessionalTaxSlab) => {
    if (!window.confirm(`Delete Professional Tax slab for ${row.state || 'this state'}?`)) return
    setSetup(current => ({ ...current, statutory: { ...current.statutory, ptStateSlabs: (current.statutory.ptStateSlabs ?? []).filter(item => item.id !== row.id) } }))
  }
  const uploadLogo = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => o('logoDataUrl', String(reader.result || ''))
    reader.readAsDataURL(file)
  }
  const uploadClientLogo = (file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      notify('Client logo must be a PNG, JPG or WebP image.', 'error')
      return
    }
    if (file.size > 1024 * 1024) {
      notify('Client logo must be 1 MB or smaller.', 'error')
      return
    }
    const reader = new FileReader()
    reader.onload = () => setClient(current => ({ ...current, logoDataUrl: String(reader.result || '') }))
    reader.readAsDataURL(file)
  }
  const notify = (message: string, type: ToastType = 'success') => { onMessage(message); toast(message, type) }
  const notifyFromChild = (message: string) => notify(message, isErrorMessage(message) ? 'error' : 'success')
  const activeEmployees = employees.filter(item => item.isActive)
  const activeGroups = attendanceGroups.filter(item => item.isActive)
  const blockDeleteIfLinked = (item: string, links: string[]) => {
    const linked = links.filter(Boolean)
    if (!linked.length) return false
    notify(`Cannot delete ${item}. Linked records: ${linked.join(' | ')}`, 'warning')
    return true
  }
  const clientDeleteLinks = (row: Client) => {
    const id = String(row.id)
    return [
      countLink(locations.filter(item => item.isActive && String(item.clientId) === id).length, 'work location'),
      countLink(activeEmployees.filter(item => String(item.clientId) === id).length, 'employee'),
      namedLink('Salary templates', setup.salaryStructures.filter(item => refId(item.clientId) === id).map(item => item.name)),
      namedLink('Payslip templates', setup.payslipTemplates.filter(item => refId(item.clientId) === id).map(item => item.name)),
      countLink(setup.tax.clientSettings.filter(item => refId(item.clientId) === id && item.active).length, 'tax rule'),
      namedLink('Attendance policies', activeGroups.filter(item => String(item.clientId) === id).map(item => item.name))
    ]
  }
  const locationDeleteLinks = (row: WorkLocation) => [
    countLink(activeEmployees.filter(item => item.workLocationId === row.id).length, 'employee'),
    namedLink('Attendance policies', activeGroups.filter(item => item.workLocationId === row.id).map(item => item.name))
  ]
  const dropdownDeleteLinks = (row: Drop) => {
    const type = row.type, value = row.value.trim()
    if (type === 'Department') return [
      countLink(activeEmployees.filter(item => item.department === value).length, 'employee'),
      namedLink('Attendance policies', activeGroups.filter(item => item.department === value).map(item => item.name))
    ]
    if (type === 'Designation') return [
      countLink(activeEmployees.filter(item => item.designation === value).length, 'employee'),
      namedLink('Attendance policies', activeGroups.filter(item => item.designation === value).map(item => item.name))
    ]
    if (type === 'Work Week') return [
      setup.schedule.workWeek === value ? 'Payroll setup pay schedule' : '',
      namedLink('Attendance policies', activeGroups.filter(item => item.workWeek === value).map(item => item.name))
    ]
    if (type === 'State') return [
      org.state === value ? 'Organization address' : '',
      setup.statutory.ptState === value ? 'Professional Tax setup' : '',
      setup.statutory.lwfState === value ? 'LWF setup' : '',
      countLink(locations.filter(item => item.isActive && item.state === value).length, 'work location'),
      countLink((setup.statutory.ptStateSlabs ?? []).filter(item => item.state === value).length, 'PT slab')
    ]
    if (isCityType(type)) {
      const state = cityState(type)
      return [
        org.state === state && org.city === value ? 'Organization address' : '',
        countLink(locations.filter(item => item.isActive && item.state === state && item.city === value).length, 'work location')
      ]
    }
    return []
  }
  const componentDeleteLinks = (row: Component) => [
    namedLink('Salary templates', setup.salaryStructures.filter(structure => structure.lines.some(line => Number(line.componentId) === row.id)).map(item => item.name)),
    countLink(setup.tax.clientSettings.filter(item => item.active && item.taxDeductionComponentCode === row.code).length, 'client tax setting')
  ]
  const saveAll = async (event: FormEvent) => { event.preventDefault(); setSaving(true); await saveOrganization(org); await saveSetup({ ...setup, tax: { ...setup.tax, pan: org.pan || setup.tax.pan, tan: org.tanNumber || setup.tax.tan }, statutory: { ...setup.statutory, ptNumber: org.professionalTaxNumber || setup.statutory.ptNumber } }); window.dispatchEvent(new CustomEvent('organization-updated', { detail: org })); notify('Settings saved.'); setSaving(false) }
  const saveClient = async () => { if (!client.name.trim()) return notify('Client name is required.', 'error'); if (client.subdomain && !/^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(client.subdomain.trim().toLowerCase())) return notify('Subdomain must be a DNS label using letters, numbers, or hyphens.', 'error'); const response = await persistClient({ ...client, subdomain: client.subdomain.trim().toLowerCase() }, { toast: false }); notify(response.ok ? client.id ? 'Client updated.' : 'Client saved.' : response.error || 'Unable to save client.', response.ok ? 'success' : 'error'); if (response.ok) { setClient(client0); setClientDrawerOpen(false); await load() } }
  const deleteClient = async (row: Client) => {
    if (blockDeleteIfLinked(row.name, clientDeleteLinks(row))) return
    if (!window.confirm(`Delete ${row.name}?`)) return
    const response = await persistClient({ ...row, isActive: false }, { toast: false })
    notify(response.ok ? 'Client deleted.' : response.error || 'Unable to delete client.', response.ok ? 'success' : 'error')
    if (response.ok) { if (client.id === row.id) setClient(client0); await load() }
  }
  const runBulkUploadJob = async (file: File, setUpload: Dispatch<SetStateAction<SettingsBulkUpload>>, startImport: ImportStart, getImportJob: ImportStatus, failureText: string) => {
    setUpload({ open: true, state: 'uploading', percent: 1, summary: { totalRows: 0 } })
    const start = await startImport(file)
    if (!start.ok || !start.data.jobId) {
      setUpload({ open: true, state: 'error', percent: 100, summary: { ...start.data, errors: start.data.errors?.length ? start.data.errors : [start.error || 'Upload failed.'] } })
      return
    }
    let job = start.data
    while (job.state === 'Queued' || job.state === 'Processing') {
      const percent = job.totalRows ? Math.min(99, Math.round((job.completedRows / job.totalRows) * 100)) : 5
      setUpload({ open: true, state: 'uploading', percent, summary: job })
      await wait(700)
      job = await getImportJob(job.jobId)
    }
    const percent = job.totalRows ? Math.round((job.completedRows / job.totalRows) * 100) : 100
    if (job.state === 'Completed') {
      setUpload({ open: true, state: 'success', percent: 100, summary: job })
      await load()
      return
    }
    setUpload({ open: true, state: 'error', percent, summary: { ...job, errors: job.errors?.length ? job.errors : [failureText] } })
  }
  const previewBulkUploadData = (file: File, title: string, data: ImportPreviewData, rules: ImportPreviewRules, onConfirm: (file: File) => Promise<void>) => {
    const issues = validateImportPreview(data, rules)
    setBulkPreview({ open: true, title, fileName: file.name, headers: data.headers, rows: data.rows, issues })
    setBulkPreviewConfirm(() => async (preview: BulkUploadPreviewState) => onConfirm(previewToXlsxFile(preview, file.name)))
  }
  const previewBulkUpload = async (file: File, title: string, rules: ImportPreviewRules, onConfirm: (file: File) => Promise<void>) => {
    try { previewBulkUploadData(file, title, await parseImportPreviewFile(file), rules, onConfirm) }
    catch (error) { notify(error instanceof Error ? error.message : 'Unable to preview import file.', 'error') }
  }
  const parseDropdownPreviewData = async (file: File): Promise<ImportPreviewData> => {
    const sheets = await parseImportPreviewSheets(file)
    const first = sheets[0]
    if (!first) return { headers: [], rows: [] }
    if (first.headers.some(header => importNorm(header) === 'mastertype')) return first
    const rows: string[][] = []
    for (const sheet of sheets) {
      const type = dropdownTypeFromSheet(sheet.name)
      if (!type) continue
      for (const row of sheet.rows) {
        const value = previewCell(sheet.headers, row, 'Value')
        const active = previewCell(sheet.headers, row, 'Active')
        const clientId = isClientScopedDropdown(type) ? previewCell(sheet.headers, row, 'Client Id') : ''
        const state = type === 'City' ? previewCell(sheet.headers, row, 'State') : ''
        const configJson = type === 'Work Week' ? previewCell(sheet.headers, row, 'Config Json') || buildWorkWeekConfigJson(previewCell(sheet.headers, row, 'Working Days'), previewCell(sheet.headers, row, 'Off Saturdays')) : ''
        if ([value, active, clientId, state, configJson].some(Boolean)) rows.push([sheet.name, type, value, clientId, state, active, configJson])
      }
    }
    return { headers: ['Sheet', 'Master Type', 'Value', 'Client Id', 'State', 'Active', 'Config Json'], rows }
  }
  const confirmBulkPreview = async (preview: BulkUploadPreviewState) => {
    if (!bulkPreviewConfirm) return
    const action = bulkPreviewConfirm
    setBulkPreviewImporting(true)
    setBulkPreview(emptyBulkUploadPreview)
    setBulkPreviewConfirm(null)
    try {
      await action(preview)
    } finally {
      setBulkPreviewImporting(false)
    }
  }
  const downloadClientTemplate = () => {
    downloadXlsx('client-import-template.xlsx', [
      { name: 'Clients', rows: [clientImportHeaders, ['Acme Services Pvt Ltd', 'ACME', 'Priya Sharma', 'priya@example.com', '9876543210', 'Registered office address', 'TRUE']] },
      { name: 'Instructions', rows: [['Field', 'Required', 'Notes'], ['Client Name', 'Yes', 'Unique client display name. Existing names will be updated.'], ['Code', 'No', 'Used to update an existing client when matched.'], ['Contact Person', 'No', 'Primary contact name.'], ['Email', 'No', 'Must be valid when filled.'], ['Phone', 'No', 'Primary phone number.'], ['Address', 'No', 'Client address.'], ['Active', 'No', 'TRUE/FALSE. Blank means TRUE.']] }
    ])
    setClientTemplateDownloaded(true)
    notify('Client import template downloaded.', 'info')
  }
  const uploadClients = async (file: File | null) => {
    if (!file) return
    if (!clientTemplateDownloaded) {
      const errors = ['Download the client template before uploading.']
      setClientUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors } })
      notify(errors[0], 'error')
      return
    }
    await previewBulkUpload(file, 'Client bulk upload preview', clientPreviewRules, selected => runBulkUploadJob(selected, setClientUpload, startClientImport, getClientImportJob, 'Client import failed. No rows were saved.'))
  }
  const downloadLocationTemplate = () => {
    const firstClient = clients[0]
    downloadXlsx('work-location-import-template.xlsx', [
      { name: 'Work Locations', rows: [workLocationImportHeaders, [firstClient ? String(firstClient.id) : '', 'Head Office', 'Registered office address', 'Delhi', 'New Delhi', '110001', '', 'TRUE', 'TRUE']] },
      { name: 'Clients', rows: [['Client Id', 'Client Name', 'Client Code'], ...clients.map(item => [String(item.id), item.name, item.code || ''])] }
    ])
    setLocationTemplateDownloaded(true)
    notify('Work-location import template downloaded.', 'info')
  }
  const uploadWorkLocations = async (file: File | null) => {
    if (!file) return
    if (!locationTemplateDownloaded) {
      const errors = ['Download the work-location template before uploading.']
      setLocationUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors } })
      notify(errors[0], 'error')
      return
    }
    const clientIds = new Set(clients.map(item => String(item.id)))
    await previewBulkUpload(file, 'Work-location bulk upload preview', {
      ...workLocationPreviewRules,
      custom: (row, rowNumber) => {
        const issues: ImportPreviewIssue[] = []
        const clientId = row['Client Id']
        if (clientId && !clientIds.has(clientId)) issues.push({ rowNumber, column: 'Client Id', message: `Client Id ${clientId} was not found.` })
        if (row.PIN && !/^[1-9][0-9]{5}$/.test(row.PIN)) issues.push({ rowNumber, column: 'PIN', message: 'PIN must be a valid 6-digit PIN code.' })
        return issues
      }
    }, selected => runBulkUploadJob(selected, setLocationUpload, startWorkLocationImport, getWorkLocationImportJob, 'Work-location import failed. No rows were saved.'))
  }
  const downloadDropTemplate = () => {
    const firstClientId = clients[0] ? String(clients[0].id) : '1'
    const referenceRows = [['Clients', '', '', ''], ['Client Id', 'Client Name', 'Client Code', ''], ...clients.map(item => [String(item.id), item.name, item.code || '', '']), ['', '', '', ''], ['Sheet', 'Required columns', 'Example row', 'Notes'], ...dropTypes.map(type => [type, dropdownSheetHeaders(type).join(', '), dropdownSheetExample(type, firstClientId).join(' | '), isClientScopedDropdown(type) ? 'Client Id must match Clients sheet.' : type === 'City' ? 'State must exist or will be created as a state master.' : 'Value is the dropdown text.']), ...dropdownWorkWeekReferenceRows]
    downloadXlsx('dropdown-master-import-template.xlsx', [
      ...dropTypes.map(type => ({ name: type, rows: [dropdownSheetHeaders(type), dropdownSheetExample(type, firstClientId)] })),
      { name: 'Reference', rows: referenceRows }
    ])
    setDropTemplateDownloaded(true)
    notify('Dropdown master import template downloaded.', 'info')
  }
  const uploadDrops = async (file: File | null) => {
    if (!file) return
    if (!dropTemplateDownloaded) {
      const errors = ['Download the dropdown master template before uploading.']
      setDropUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors } })
      notify(errors[0], 'error')
      return
    }
    const clientIds = new Set(clients.map(item => String(item.id)))
    try {
      previewBulkUploadData(file, 'Dropdown master bulk upload preview', await parseDropdownPreviewData(file), {
        ...dropdownPreviewRules,
        custom: (row, rowNumber) => {
          const issues: ImportPreviewIssue[] = []
          const type = row['Master Type']?.toLowerCase()
          const clientId = row['Client Id']
          if (type === 'employee grade' || type === 'travel type') {
            if (!clientId) issues.push({ rowNumber, column: 'Client Id', message: `Client Id is required for ${row['Master Type']}.` })
            else if (!clientIds.has(clientId)) issues.push({ rowNumber, column: 'Client Id', message: `Client Id ${clientId} was not found.` })
          }
          if (type === 'city' && !row.State) issues.push({ rowNumber, column: 'State', message: 'State is required for City.' })
          if (type === 'work week' || row['Config Json']) {
            const jsonIssue = type === 'work week' ? validateWorkWeekJson(row['Config Json']) : (() => { try { JSON.parse(row['Config Json']); return '' } catch { return 'Config Json must be valid JSON.' } })()
            if (jsonIssue) issues.push({ rowNumber, column: 'Config Json', message: jsonIssue })
          }
          return issues
        }
      }, selected => runBulkUploadJob(selected, setDropUpload, startDropdownImport, getDropdownImportJob, 'Dropdown master import failed. No rows were saved.'))
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to preview dropdown import file.', 'error')
    }
  }
  const downloadSalaryComponentTemplate = () => {
    const flag = (value: boolean) => value ? 'TRUE' : 'FALSE'
    const rows = setup.salaryComponents.length
      ? setup.salaryComponents.map(item => [item.code, item.category, item.name, item.componentType, item.componentRole, item.statutoryType, item.payType, item.calculationType, item.value, item.formula, item.baseComponent, flag(item.taxable), flag(item.ctc), flag(item.proRata), flag(item.fbp), flag(item.restrictFbp), item.epf, flag(item.esi), flag(item.recurring), flag(item.scheduled), item.investmentType, item.correctionOf, item.priority, flag(item.active)])
      : [['BASIC', 'Earning', 'Basic Salary', 'Basic', 'Regular Earning', 'None', 'Fixed Pay', 'Fixed Amount', '0', '', '', 'TRUE', 'TRUE', 'TRUE', 'FALSE', 'FALSE', 'Never', 'FALSE', 'TRUE', 'FALSE', '', '', '100', 'TRUE']]
    downloadXlsx('salary-component-import-template.xlsx', [
      { name: 'Salary Components', rows: [salaryComponentImportHeaders, ...rows] },
      { name: 'Reference', rows: [['Categories', componentTabs.join(', '), ''], ['Component Roles', componentRoleOptions.join(', '), ''], ['Statutory Types', statutoryTypeOptions.join(', '), ''], ['Calculation Types', calculationOptions.join(', '), ''], ['Pay Types', 'Fixed Pay, Variable Pay', ''], ['EPF Options', 'Never, Always, Only if employee is PF eligible', ''], ['', '', ''], ['Existing Code', 'Name', 'Category'], ...setup.salaryComponents.map(item => [item.code, item.name, item.category])] }
    ])
    setComponentTemplateDownloaded(true)
    notify('Salary component import template downloaded.', 'info')
  }
  const uploadSalaryComponents = async (file: File | null) => {
    if (!file) return
    if (!componentTemplateDownloaded) {
      const errors = ['Download the salary component template before uploading.']
      setComponentUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors } })
      notify(errors[0], 'error')
      return
    }
    await previewBulkUpload(file, 'Salary component bulk upload preview', salaryComponentPreviewRules, selected => runBulkUploadJob(selected, setComponentUpload, startSalaryComponentImport, getSalaryComponentImportJob, 'Salary component import failed. No rows were saved.'))
  }
  const downloadSalaryTemplateTemplate = () => {
    const flag = (value: boolean) => value ? 'TRUE' : 'FALSE'
    const componentsById = new Map(setup.salaryComponents.map(item => [String(item.id), item]))
    const rows = setup.salaryStructures.flatMap(template => template.lines.map(line => {
      const component = componentsById.get(String(line.componentId))
      return [refId(template.clientId), template.name, template.annualCtc, flag(template.active), component?.code || String(line.componentId), line.value]
    }))
    const sampleClient = clients[0]
    const sampleComponent = setup.salaryComponents.find(item => item.code === 'BASIC') ?? setup.salaryComponents[0]
    downloadXlsx('salary-template-import-template.xlsx', [
      { name: 'Salary Templates', rows: [salaryTemplateImportHeaders, ...(rows.length ? rows : [[sampleClient ? String(sampleClient.id) : 'ALL', 'Standard Salary', '600000', 'TRUE', sampleComponent?.code || 'BASIC', sampleComponent?.formula || sampleComponent?.value || 'CTC * 40%']])] },
      { name: 'Reference', rows: [['Clients', '', ''], ['Client Id', 'Client Name', 'Client Code'], ...clients.map(item => [String(item.id), item.name, item.code || '']), ['', '', ''], ['Components', '', ''], ['Component Code', 'Name', 'Category'], ...setup.salaryComponents.map(item => [item.code, item.name, item.category])] }
    ])
    setSalaryTemplateDownloaded(true)
    notify('Salary template import template downloaded.', 'info')
  }
  const uploadSalaryTemplates = async (file: File | null) => {
    if (!file) return
    if (!salaryTemplateDownloaded) {
      const errors = ['Download the salary template before uploading.']
      setSalaryTemplateUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors } })
      notify(errors[0], 'error')
      return
    }
    const clientIds = new Set(clients.map(item => String(item.id)))
    const componentCodes = new Set(setup.salaryComponents.map(item => item.code.toUpperCase()))
    await previewBulkUpload(file, 'Salary template bulk upload preview', {
      ...salaryTemplatePreviewRules,
      custom: (row, rowNumber) => {
        const issues: ImportPreviewIssue[] = []
        const clientText = row['Client Ids']
        const clientValues = clientText.toUpperCase() === 'ALL' ? [] : clientText.split(/[;,|]/).map(item => refId(item.trim())).filter(Boolean)
        for (const clientId of clientValues) if (!clientIds.has(clientId)) issues.push({ rowNumber, column: 'Client Ids', message: `Client Id ${clientId} was not found.` })
        const code = row['Component Code']?.toUpperCase()
        if (code && !componentCodes.has(code)) issues.push({ rowNumber, column: 'Component Code', message: `Component Code ${code} was not found.` })
        return issues
      }
    }, selected => runBulkUploadJob(selected, setSalaryTemplateUpload, startSalaryTemplateImport, getSalaryTemplateImportJob, 'Salary template import failed. No rows were saved.'))
  }
  const downloadBillingTemplate = () => {
    const flag = (value: boolean) => value ? 'TRUE' : 'FALSE'
    const firstClient = clients[0]
    const rows = billingRows.length
      ? billingRows.map(row => [String(row.clientId || ''), row.workLocationId ? String(row.workLocationId) : '', row.rateCardType, row.rateType, String(row.value ?? 0), row.taxInclusive ? 'Inclusive' : 'Excluding', String(row.gstRatePercent ?? 18), String(row.effectiveFrom).slice(0, 10), row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : '', flag(row.isActive)])
      : [[firstClient ? String(firstClient.id) : '', '', 'All', 'Percentage', '0', 'Excluding', '18', new Date().toISOString().slice(0, 10), '', 'TRUE']]
    downloadXlsx('client-billing-import-template.xlsx', [
      { name: 'Client Billing', rows: [billingImportHeaders, ...rows] },
      { name: 'Reference', rows: [['Clients', '', ''], ['Client Id', 'Client Name', 'Client Code'], ...clients.map(item => [String(item.id), item.name, item.code || '']), ['', '', ''], ['Work Locations', '', ''], ['Work Location Id', 'Client Id', 'Work Location Name'], ...locations.filter(item => item.isActive).map(item => [String(item.id), String(item.clientId), item.name]), ['', '', ''], ['Options', 'Values', 'Notes'], ['Rate Card Type', billingRateCardTypes.join(', '), ''], ['Rate Type', billingRateTypes.join(', '), ''], ['Tax Basis', 'Excluding, Inclusive', ''], ['Work Location Id', 'Blank or 0', 'Applies to all locations for that client'], ['Active', 'TRUE, FALSE', '']] }
    ])
    setBillingTemplateDownloaded(true)
    notify('Client billing import template downloaded.', 'info')
  }
  const uploadBillingConfigurations = async (file: File | null) => {
    if (!file) return
    if (!billingTemplateDownloaded) {
      const errors = ['Download the client billing template before uploading.']
      setBillingUpload({ open: true, state: 'error', percent: 0, summary: { totalRows: 0, errors } })
      notify(errors[0], 'error')
      return
    }
    const clientIds = new Set(clients.map(item => String(item.id)))
    const locationClientById = new Map(locations.filter(item => item.isActive).map(item => [String(item.id), String(item.clientId)]))
    await previewBulkUpload(file, 'Client billing bulk upload preview', {
      ...billingPreviewRules,
      custom: (row, rowNumber) => {
        const issues: ImportPreviewIssue[] = []
        const clientId = row['Client Id']
        const locationId = row['Work Location Id']
        if (clientId && !clientIds.has(clientId)) issues.push({ rowNumber, column: 'Client Id', message: `Client Id ${clientId} was not found.` })
        if (locationId && locationId !== '0' && locationClientById.get(locationId) !== clientId) issues.push({ rowNumber, column: 'Work Location Id', message: `Work Location Id ${locationId} was not found for Client Id ${clientId}.` })
        const value = Number(row.Value)
        if (row.Value && Number.isFinite(value) && value < 0) issues.push({ rowNumber, column: 'Value', message: 'Value cannot be negative.' })
        const gst = Number(row['GST Rate %'])
        if (row['GST Rate %'] && Number.isFinite(gst) && (gst < 0 || gst > 100)) issues.push({ rowNumber, column: 'GST Rate %', message: 'GST Rate % must be between 0 and 100.' })
        const from = row['Effective From'] ? Date.parse(row['Effective From']) : Number.NaN
        const to = row['Effective To'] ? Date.parse(row['Effective To']) : Number.NaN
        if (!Number.isNaN(from) && !Number.isNaN(to) && to < from) issues.push({ rowNumber, column: 'Effective To', message: 'Effective To cannot be before Effective From.' })
        return issues
      }
    }, selected => runBulkUploadJob(selected, setBillingUpload, startClientBillingImport, getClientBillingImportJob, 'Client billing import failed. No rows were saved.'))
  }
  const applyLocationClient = (value: string) => {
    const clientId = Number(refId(value) || 0)
    const selectedClient = clients.find(item => item.id === clientId)
    setLocation(current => ({ ...current, clientId, clientName: selectedClient?.name || '' }))
  }
  const saveLocation = async () => {
    if (!location.clientId) return notify('Select a client.', 'error')
    if (!location.name.trim()) return notify('Location name is required.', 'error')
    const response = await saveWorkLocation(location)
    notify(response.ok ? 'Work location saved.' : response.error || 'Review the work location fields.', response.ok ? 'success' : 'error')
    if (response.ok) { setLocation(location0); setLocationDrawerOpen(false); await load() }
  }
  const openLocationRules = (clientId = requestedLocationClient?.id || payslipFixedClientId || 0, workLocationId?: number, componentIds?: string[], templateLines?: StructureLine[], templateId?: string) => {
    setLocationRulesDirty(false)
    setLocationRulesTarget({ clientId, workLocationId, componentIds, templateLines, templateId })
  }
  const closeLocationRules = () => {
    if (locationRulesSaving || locationRulesDirty && !window.confirm('Discard unsaved location salary rules?')) return
    setLocationRulesTarget(null); setLocationRulesDirty(false)
  }
  const deleteLocation = async (row: WorkLocation) => {
    if (blockDeleteIfLinked(row.name, locationDeleteLinks(row))) return
    if (!window.confirm(`Delete ${row.name}?`)) return
    const response = await saveWorkLocation({ ...row, isActive: false, isPrimary: false })
    notify(response.ok ? 'Work location deleted.' : response.error || 'Unable to delete work location.', response.ok ? 'success' : 'error')
    if (response.ok) { if (location.id === row.id) setLocation(location0); await load() }
  }
  const activeDrops = drops.filter(item => item.isActive)
  const activeClientIds = new Set(clients.map(item => String(item.id)))
  const payslipClientId = Number(refId(payslip.clientId)) || 0
  const savedPayslipRows = setup.payslipTemplates.filter(item => (!item.clientId || activeClientIds.has(refId(item.clientId))) && (!payslipClientId || Number(refId(item.clientId)) === payslipClientId) && (!payslipFixedClientId || Number(refId(item.clientId)) === payslipFixedClientId))
  const previewPayslip = savedPayslipRows.find(item => item.id === previewPayslipId)
  const payslipReadyClientIds = new Set(clients.filter(item => setup.salaryStructures.some(value => value.active && value.lines.length > 0 && salaryTemplateClientIds(value.clientId).includes(item.id))).map(item => item.id))
  const payslipSalaryTemplates = setup.salaryStructures.filter(value => value.active && value.lines.length > 0 && salaryTemplateClientIds(value.clientId).includes(payslipClientId))
  const canCreatePayslip = payslipReady && payslipReadyClientIds.has(payslipClientId)
  const legacyPayslipSalary = payslipSalaryTemplates.find(value => String(value.id) === legacyPayslipSalaryId) ?? (payslipSalaryTemplates.length === 1 ? payslipSalaryTemplates[0] : undefined)
  const stateOptions = unique([...activeDrops.filter(item => item.type === 'State').map(item => item.value), ...locations.map(item => item.state), org.state, location.state, dropState, setup.statutory.ptState, setup.statutory.lwfState, ptSlab.state, ...(setup.statutory.ptStateSlabs ?? []).map(item => item.state)])
  const cityOptions = (state: string) => unique([...activeDrops.filter(item => isCityType(item.type) && (!state || item.type === cityType(state))).map(item => item.value), ...locations.filter(item => !state || item.state === state).map(item => item.city), !state || org.state === state ? org.city : '', !state || location.state === state ? location.city : ''])
  const clientName = (id: string | number) => clients.find(item => String(item.id) === refId(id))?.name || (id ? String(id).split(':')[1] || `Client #${refId(id)}` : 'Default')
  const addCityForSelectedState = async (city: string) => {
    const state = location.state.trim(), value = city.trim()
    if (!state) { notify('Select a state before adding a city.', 'error'); return false }
    if (!value) { notify('City name is required.', 'error'); return false }
    const actualType = cityType(state)
    const duplicate = drops.find(item => Number(item.clientId || 0) === 0 && item.type.toLowerCase() === actualType.toLowerCase() && item.value.trim().toLowerCase() === value.toLowerCase())
    if (duplicate?.isActive) { setLocation(current => ({ ...current, city: duplicate.value })); notify('City already exists and has been selected.', 'info'); return true }
    const response = await saveDropdown(duplicate ? { ...duplicate, value, type: actualType, isActive: true } : { ...drop0, value, type: actualType, isActive: true }, { toast: false })
    notify(response.ok ? 'City added.' : response.error || 'Unable to add city.', response.ok ? 'success' : 'error')
    if (!response.ok) return false
    setLocation(current => ({ ...current, city: value }))
    await load()
    return true
  }
  const selectedDropType = drop.type === 'City' ? 'City' : drop.type
  const visibleDrops = drops.filter(item => item.isActive && (selectedDropType === 'City' ? isCityType(item.type) && (!dropState || item.type === cityType(dropState)) : item.type === selectedDropType))
  const changeDropType = (type: string) => { const workWeek = workWeekPayload(defaultWorkWeekConfig); setDrop(type === 'Work Week' ? { ...drop0, type, ...workWeek } : { ...drop0, type, clientId: isClientScopedDropdown(type) ? clients[0]?.id || 0 : 0 }); setDropState('') }
  const editDrop = (row: Drop) => { setDropDrawerOpen(true); if (isCityType(row.type)) { setDropState(cityState(row.type)); setDrop({ ...row, type: 'City' }); return } setDropState(''); setDrop(row.type === 'Work Week' ? { ...row, ...workWeekPayload(parseWorkWeekConfig(row)) } : row) }
  const seedWorkWeekPatterns = async () => {
    let inserted = 0, updated = 0
    for (const pattern of workWeekPatternConfigs) {
      const config = normalizeWorkWeekConfig(pattern.config)
      const existing = drops.find(item => item.type === 'Work Week' && item.value.trim().toLowerCase() === pattern.value.toLowerCase())
      const payload = { ...(existing ?? drop0), clientId: 0, type: 'Work Week', value: pattern.value, configJson: JSON.stringify(config), isActive: true }
      const response = await saveDropdown(payload, { toast: false })
      if (!response.ok) return notify(response.error || `Unable to save ${pattern.value}.`, 'error')
      if (existing) updated += 1
      else inserted += 1
    }
    notify(`Work week patterns ready. ${inserted} added, ${updated} refreshed.`, 'success')
    await load()
  }
  const saveDrop = async () => {
    const actualType = drop.type === 'City' ? dropState ? cityType(dropState) : '' : drop.type
    if (!actualType || !drop.value.trim()) return notify(drop.type === 'City' ? 'Select a state and city for the city master.' : 'Dropdown value is required.', 'error')
    const value = drop.value.trim()
    if (actualType === 'Work Week' && !parseWorkWeekConfig(drop).workingDays.length) return notify('Select at least one working day.', 'error')
    const clientId = isClientScopedDropdown(actualType) ? Number(drop.clientId || 0) : drop.id ? Number(drop.clientId || 0) : 0
    if (isClientScopedDropdown(actualType) && !clientId) return notify(`Select a client for ${actualType}.`, 'error')
    const duplicate = drops.find(item => item.id !== drop.id && Number(item.clientId || 0) === clientId && item.type.toLowerCase() === actualType.toLowerCase() && item.value.trim().toLowerCase() === value.toLowerCase())
    if (duplicate?.isActive) return notify(`${value} already exists in ${drop.type === 'City' ? dropState : actualType}.`, 'error')
    const payload = duplicate && !drop.id ? { ...duplicate, clientId, value, type: actualType, isActive: true } : { ...drop, clientId, type: actualType, value }
    const response = await saveDropdown(payload, { toast: false })
    notify(response.ok ? drop.id ? 'Dropdown value updated.' : 'Dropdown value added.' : response.error || 'Dropdown save failed.', response.ok ? 'success' : 'error')
    if (response.ok) { setDrop({ ...drop0, type: drop.type, clientId: isClientScopedDropdown(drop.type) ? clientId : 0 }); setDropDrawerOpen(false); await load() }
  }
  const deleteDrop = async (row: Drop) => {
    if (blockDeleteIfLinked(row.value, dropdownDeleteLinks(row))) return
    if (!window.confirm(`Delete ${row.value}?`)) return
    const response = await saveDropdown({ ...row, isActive: false }, { toast: false })
    notify(response.ok ? 'Dropdown value deleted.' : response.error || 'Dropdown delete failed.', response.ok ? 'success' : 'error')
    if (response.ok) await load()
  }
  const openNewComponent = (category: string, onCreated?: (saved: Component) => void) => {
    setComponent({ ...component0, ...newComponentClassification(category) })
    setComponentEditor({ onCreated })
  }
  const persistComponentSetup = async (nextSetup: Setup, success: string) => { setComponentSaving(true); const response = await saveSetup(nextSetup, { toast: false }); setComponentSaving(false); if (!response.ok) { notify(response.error || 'Unable to save salary components.', 'error'); return false } setSetup(nextSetup); notify(success); return true }
  const saveComponent = async () => {
    if (componentEditor?.onCreated && !canCreateSharedSalaryMaster) {
      notify('You need permission to create shared salary components.', 'error')
      return
    }
    const original = setup.salaryComponents.find(item => item.id === component.id)
    const row = { ...component, id: component.id || Date.now(), code: original ? original.code : component.code.trim().toUpperCase() }
    const errors = validateSalaryComponent(row, setup.salaryComponents, original)
    if (errors.length) { notify(errors[0], 'error'); return }
    if (!clientScopedAdmin && session?.user.clientAccessMode !== 'Selected') {
      setComponentSaving(true)
      try {
        const response = await saveSalaryComponent(row, original, { toast: false })
        if (!response.ok) { notify(response.error || 'Unable to save salary component.', 'error'); return }
        setSetup(current => ({ ...current, salaryComponents: [...current.salaryComponents.filter(item => item.id !== response.data.id), response.data] }))
        notify(componentEditor?.onCreated && !response.data.active ? 'Component saved as inactive. Activate it in Salary Components to add it to a template.' : original ? 'Salary component updated successfully.' : 'Salary component added successfully.')
        componentEditor?.onCreated?.(response.data)
        setComponent({ ...component0, category: componentTab }); setComponentEditor(null)
      } finally { setComponentSaving(false) }
      return
    }
    const nextSetup = { ...setup, salaryComponents: [...setup.salaryComponents.filter(item => item.id !== row.id), row] }
    if (await persistComponentSetup(nextSetup, original ? 'Salary component updated successfully.' : 'Salary component added successfully.')) { setComponent({ ...component0, category: componentTab }); setComponentEditor(null) }
  }
  const editComponent = (row: Component) => { if (componentTabs.includes(row.category as ComponentCategory)) setComponentTab(row.category as ComponentCategory); setComponent(normalizeComponentForUi(row)); setComponentEditor({}) }
  const deleteComponent = async (row: Component) => { if (blockDeleteIfLinked(row.name || row.code, componentDeleteLinks(row))) return; if (!window.confirm(`Delete ${row.name || row.code}?`)) return; await persistComponentSetup({ ...setup, salaryComponents: setup.salaryComponents.filter(item => item.id !== row.id) }, 'Salary component deleted successfully.'); if (component.id === row.id) { setComponent({ ...component0, category: componentTab }); setComponentEditor(null) } }
  const toggleBillingModule = async (enabled: boolean) => {
    const response = await saveClientBillingModule({ isEnabled: enabled, advancedCostingEnabled: billingAdvancedEnabled })
    notify(response.ok ? enabled ? 'Client billing configuration enabled.' : 'Client billing configuration disabled.' : response.error || 'Unable to update billing module.', response.ok ? 'success' : 'error')
    if (response.ok) setBillingEnabled(enabled)
  }
  const toggleAdvancedBilling = async (enabled: boolean) => {
    const response = await saveClientBillingModule({ isEnabled: billingEnabled, advancedCostingEnabled: enabled })
    notify(response.ok ? enabled ? 'Advanced costing enabled.' : 'Advanced costing disabled.' : response.error || 'Unable to update advanced costing.', response.ok ? 'success' : 'error')
    if (response.ok) setBillingAdvancedEnabled(enabled)
  }
  const openBillingDrawer = () => { setBillingRow({ ...billing0, clientId: clients[0]?.id || 0 }); setBillingDrawerOpen(true) }
  const editBilling = (row: ClientBillingConfiguration) => { setBillingRow({ ...billing0, ...row, effectiveFrom: String(row.effectiveFrom).slice(0, 10), effectiveTo: row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : null }); setBillingDrawerOpen(true) }
  const saveBilling = async () => {
    if (!billingRow.clientId) return notify('Select a client.', 'error')
    if (billingRow.value < 0) return notify('Value cannot be negative.', 'error')
    if (billingRow.gstRatePercent < 0 || billingRow.gstRatePercent > 100) return notify('GST rate must be between 0 and 100.', 'error')
    if (!billingRow.effectiveFrom) return notify('Effective from date is required.', 'error')
    const response = await saveClientBillingConfiguration(billingRow)
    notify(response.ok ? billingRow.id ? 'Billing configuration updated.' : 'Billing configuration saved.' : response.error || 'Unable to save billing configuration.', response.ok ? 'success' : 'error')
    if (response.ok) { setBillingDrawerOpen(false); setBillingRow(billing0); setBillingRows(await getClientBillingConfigurations()) }
  }
  const deleteBilling = async (row: ClientBillingConfiguration) => {
    if (!window.confirm(`Delete billing configuration for ${row.clientName || 'this client'}?`)) return
    const response = await saveClientBillingConfiguration({ ...row, isActive: false })
    notify(response.ok ? 'Billing configuration deleted.' : response.error || 'Unable to delete billing configuration.', response.ok ? 'success' : 'error')
    if (response.ok) setBillingRows(await getClientBillingConfigurations())
  }
  const saveAdvancedLine = async () => {
    if (!billingAdvancedLine.headerId) return notify('Select a rule header.', 'error')
    const response = await saveClientBillingAdvancedLine(billingAdvancedLine)
    notify(response.ok ? billingAdvancedLine.id ? 'Advanced rule line updated.' : 'Advanced rule line saved.' : response.error || 'Unable to save advanced rule line.', response.ok ? 'success' : 'error')
    if (response.ok) { setBillingAdvancedLineDrawerOpen(false); setBillingAdvancedLine(billingAdvancedLine0); const setup = await getClientBillingAdvanced(); setBillingAdvancedHeaders(setup.headers); setBillingAdvancedLines(setup.lines) }
  }
  const saveStructure = async (draftComponents: Component[] = [], openedTemplate?: Structure) => {
    if (draftComponents.length && (!session?.user.permissions.includes('settings.manage') || isSelectedClientUser(session.originalUser))) { notify('An unrestricted Settings administrator must create the new shared salary components. Existing components can still be reused.', 'error'); return false }
    if (!structure.name.trim()) return notify('Template name is required.', 'error')
    const templateName = structure.name.trim()
    const selectedClientIds = refIds(structure.clientId)
    const targetClientIds = selectedClientIds.length ? selectedClientIds : ['']
    if (!structure.id && structure.excelSource && setup.salaryStructures.some(item => targetClientIds.includes(refId(item.clientId)) && item.name.trim().toLowerCase() === templateName.toLowerCase())) {
      notify('A saved template already uses this name for the client. Give the extracted draft a different name; the saved template has not been replaced.', 'error')
      return false
    }
    const clientId = Number(targetClientIds[0])
    if (!draftComponents.length && targetClientIds.length === 1 && clientId > 0) {
      if (structure.id && (!openedTemplate || openedTemplate.id !== structure.id || openedTemplate.clientId !== structure.clientId)) {
        notify('Reopen the saved template for this client before saving changes.', 'error')
        return false
      }
      setTemplateSaving(true)
      try {
        const draft = { ...structure, name: templateName }
        const response = structure.id && openedTemplate
          ? await updateClientSalaryTemplate(clientId, draft, openedTemplate, { toast: false })
          : await createClientSalaryTemplate(clientId, draft, { toast: false })
        if (!response.ok) { notify(response.error || 'Unable to save salary template.', 'error'); return false }
        setSetup(current => ({ ...current, salaryStructures: current.salaryStructures.some(item => item.id === response.data.id)
          ? current.salaryStructures.map(item => item.id === response.data.id ? response.data : item)
          : [...current.salaryStructures, response.data] }))
        setStructure(clientScopedAdmin ? { ...structure0, clientId: String(session?.user.clientId || '') } : structure0)
        notify(structure.id ? 'Salary template updated.' : 'Salary template saved.')
        return response.data
      } finally { setTemplateSaving(false) }
    }
    const templateKey = (row: Structure) => `${refId(row.clientId)}:${row.name.trim().toLowerCase()}`
    const rows = targetClientIds.map((clientId, index) => {
      const existing = setup.salaryStructures.find(item => item.id !== structure.id && refId(item.clientId) === clientId && item.name.trim().toLowerCase() === templateName.toLowerCase())
      return { ...structure, clientId, name: templateName, id: existing?.id || (index === 0 && structure.id ? structure.id : Date.now() + index) }
    })
    const replacementIds = new Set([structure.id, ...rows.map(item => item.id)].filter(Boolean))
    const replacementKeys = new Set(rows.map(templateKey))
    let nextComponents: Component[]
    try { nextComponents = mergeSalaryTemplateDraftComponents(setup.salaryComponents, draftComponents) }
    catch (error) { notify(error instanceof Error ? error.message : 'Review the extracted component masters.', 'error'); return false }
    const nextSetup = { ...setup, salaryComponents: nextComponents, salaryStructures: [...setup.salaryStructures.filter(item => !replacementIds.has(item.id) && !replacementKeys.has(templateKey(item))), ...rows] }
    setTemplateSaving(true)
    const response = await saveSetup(nextSetup, { toast: false })
    setTemplateSaving(false)
    if (!response.ok) { notify(response.error || 'Unable to save salary template.', 'error'); return false }
    setSetup(nextSetup)
    setStructure(clientScopedAdmin ? { ...structure0, clientId: String(session?.user.clientId || '') } : structure0)
    notify(rows.length > 1 ? `Salary template saved for ${rows.length} clients.` : rows[0]?.id === structure.id ? 'Salary template updated.' : 'Salary template saved.')
    return rows.length === 1 ? rows[0] : true
  }
  const savePayslip = async () => {
    if (!payslipReady) return notify('Wait for saved payslip settings to load before saving.', 'error')
    if (payslip.theme === excelPayslipTheme || setup.payslipTemplates.some(item => item.id === payslip.id && item.theme === excelPayslipTheme)) return notify('Save this template through its reviewed Excel Payslip design.', 'error')
    if (!payslip.name.trim()) return notify('Payslip template name is required.', 'error')
    if (!payslip.id && !canCreatePayslip) return notify('Create and save this client’s salary template before configuring its payslip.', 'error')
    const row = { ...payslip, clientId: refId(payslip.clientId), id: payslip.id || Date.now() }
    const nextSetup = { ...setup, payslipTemplates: [...setup.payslipTemplates.filter(item => item.id !== row.id), row] }
    setPayslipSaving(true)
    const response = await saveSetup(nextSetup, { toast: false })
    setPayslipSaving(false)
    if (!response.ok) return notify(response.error || 'Unable to save payslip template.', 'error')
    setSetup(nextSetup)
    setPayslip(newExcelPayslipDraft(clientScopedAdmin ? String(session?.user.clientId || '') : ''))
    notify(row.id === payslip.id ? 'Payslip template updated.' : 'Payslip template saved.')
  }
  const onPayslipDesignSaved = async (saved: PayslipDesignTemplate) => {
    setPayslipCopySeed(null)
    const row = { ...saved, clientId: String(saved.clientId) }
    const merged = { ...setup, payslipTemplates: [...setup.payslipTemplates.filter(item => item.id !== saved.id), row] }
    setSetup(current => ({ ...current, payslipTemplates: [...current.payslipTemplates.filter(item => item.id !== saved.id), row] }))
    setPayslip(row)
    setPayslipDesignRevision(current => current + 1)
    notify('Payslip template and design saved. Preview an approved payroll in Payslip Register.')
    const fresh = await getSetup(merged)
    setSetup(current => ({ ...current, payslipTemplates: fresh.payslipTemplates ?? merged.payslipTemplates }))
  }
  const managedPayslip = setup.payslipTemplates.some(item => item.id === payslip.id && item.theme === excelPayslipTheme)
  const selectPayslipClient = (value: string) => {
    if (payslipSaving) return
    const id = Number(refId(value)) || 0
    if (payslipFixedClientId && id !== payslipFixedClientId) return
    if (id > 0 && !clients.some(client => client.id === id)) return
    setPreviewPayslipId(null)
    setPayslipCopySeed(null)
    setLegacyPayslipSimulationOpen(false)
    setLegacyPayslipSalaryId('')
    const existing = setup.payslipTemplates.filter(row => row.active && Number(refId(row.clientId)) === id && id > 0).sort((left, right) => right.id - left.id)[0]
    setPayslip(existing ?? newExcelPayslipDraft(id > 0 ? String(id) : ''))
    setPayslipDesignRevision(current => current + 1)
  }
  const legacyPayslipSample = (template: typeof payslip) => <LegacyPayslipSample template={template} org={org}
    clientName={clientName(template.clientId)} components={setup.salaryComponents}
    annualCtc={setup.salaryStructures.find(item => salaryTemplateClientIds(item.clientId).includes(Number(refId(template.clientId))))?.annualCtc} />
  const renderOrganizationBody = () => {
    if (organizationTab === 'Organization') return <Row gutter={[16, 16]}><Col xs={24} lg={6}><AntCard title="Logo" size="small" className="settings-compact-panel organization-logo-panel"><FileDropZone accept="image/png,image/jpeg,image/svg+xml,image/webp" title="Drop logo here or browse" hint="PNG, JPG, SVG or WebP for payslips and documents." onFile={uploadLogo} preview={org.logoDataUrl ? <img src={org.logoDataUrl} alt="Organization logo preview" /> : <b>No logo</b>} />{org.logoDataUrl && <Button block onClick={() => o('logoDataUrl', '')}>Remove logo</Button>}</AntCard></Col><Col xs={24} lg={6}><AntCard title="Basic details" size="small" className="settings-compact-panel"><Form component={false} layout="vertical"><Form.Item label="Name" required><Input value={org.name} onChange={event => o('name', event.target.value)} /></Form.Item><Form.Item label="Legal name"><Input value={org.legalName} onChange={event => o('legalName', event.target.value)} /></Form.Item><Form.Item label="Industry"><Input value={org.industry} onChange={event => o('industry', event.target.value)} /></Form.Item></Form></AntCard></Col><Col xs={24} lg={6}><AntCard title="Tax identity" size="small" className="settings-compact-panel"><Form component={false} layout="vertical"><Form.Item label="GST Number"><Input value={org.gstin} onChange={event => o('gstin', event.target.value.toUpperCase())} /></Form.Item><Form.Item label="TAN Number"><Input value={org.tanNumber} onChange={event => o('tanNumber', event.target.value.toUpperCase())} /></Form.Item><Form.Item label="PAN"><Input value={org.pan} onChange={event => o('pan', event.target.value.toUpperCase())} /></Form.Item></Form></AntCard></Col><Col xs={24} lg={6}><AntCard title="Address" size="small" className="settings-compact-panel organization-address-panel"><Form component={false} layout="vertical"><Form.Item label="Address" required><Input value={org.addressLine1} onChange={event => o('addressLine1', event.target.value)} /></Form.Item><Form.Item label="State"><Sel v={org.state} set={value => o('state', value)} a={stateOptions} /></Form.Item><Form.Item label="City" required><Input value={org.city} onChange={event => o('city', event.target.value)} /></Form.Item><Form.Item label="PIN" required><Input value={org.postalCode} onChange={event => o('postalCode', event.target.value.replace(/\D/g, '').slice(0, 6))} /></Form.Item></Form></AntCard></Col><Col xs={24} lg={12}><AntCard title="Registered Office Address" size="small" className="settings-compact-panel"><Input.TextArea rows={3} value={org.registeredOfficeAddress} onChange={event => o('registeredOfficeAddress', event.target.value)} /></AntCard></Col><Col xs={24} lg={12}><AntCard title="Corporate Office Address" size="small" className="settings-compact-panel"><Input.TextArea rows={3} value={org.corporateOfficeAddress} onChange={event => o('corporateOfficeAddress', event.target.value)} /></AntCard></Col></Row>
    if (organizationTab === 'Tax') return <AntCard title="Tax details" size="small" className="settings-compact-panel"><Row gutter={16}><Col xs={24} md={6}><Form.Item label="PAN"><Input value={setup.tax.pan} onChange={event => u('tax', 'pan', event.target.value.toUpperCase())} /></Form.Item></Col><Col xs={24} md={6}><Form.Item label="TAN"><Input value={setup.tax.tan} onChange={event => u('tax', 'tan', event.target.value.toUpperCase())} /></Form.Item></Col><Col xs={24} md={6}><Form.Item label="AO Code"><Input value={setup.tax.aoCode} onChange={event => u('tax', 'aoCode', event.target.value)} /></Form.Item></Col><Col xs={24} md={6}><Form.Item label="Frequency"><Sel v={setup.tax.frequency} set={value => u('tax', 'frequency', value)} a={['Monthly', 'Quarterly']} /></Form.Item></Col></Row></AntCard>
    if (organizationTab === 'EPF') return <AntCard title="EPF setup" size="small" className="settings-compact-panel"><Form component={false} layout="vertical"><Row gutter={16}><Col xs={24} md={8}><Form.Item><AntCheckbox checked={setup.statutory.epf} onChange={event => u('statutory', 'epf', event.target.checked)}>Enable EPF</AntCheckbox></Form.Item></Col><Col xs={24} md={8}><Form.Item label="EPF registration no"><Input value={setup.statutory.epfNumber} onChange={event => u('statutory', 'epfNumber', event.target.value)} /></Form.Item></Col><Col xs={24} md={8}><Form.Item label="Contribution"><Sel v={setup.statutory.epfContribution} set={value => u('statutory', 'epfContribution', value)} a={['Both Employee and Employer', 'Employee only', 'Employer only']} /></Form.Item></Col></Row><Space wrap><AntCheckbox checked={setup.statutory.epfCtc} onChange={event => u('statutory', 'epfCtc', event.target.checked)}>Employer PF in CTC</AntCheckbox><AntCheckbox checked={setup.statutory.restrictPf} onChange={event => u('statutory', 'restrictPf', event.target.checked)}>Restrict PF to statutory wage ceiling</AntCheckbox><AntCheckbox checked={setup.statutory.abry} onChange={event => u('statutory', 'abry', event.target.checked)}>ABRY applicable</AntCheckbox></Space></Form></AntCard>
    if (organizationTab === 'ESI') return <AntCard title="ESI setup" size="small" className="settings-compact-panel"><Row gutter={16}><Col xs={24} md={8}><AntCheckbox checked={setup.statutory.esi} onChange={event => u('statutory', 'esi', event.target.checked)}>Enable ESI</AntCheckbox></Col><Col xs={24} md={8}><Form.Item label="ESI registration no"><Input value={setup.statutory.esiNumber} onChange={event => u('statutory', 'esiNumber', event.target.value)} /></Form.Item></Col></Row></AntCard>
    if (organizationTab === 'Professional Tax') return <AntCard title="Professional Tax" size="small" className="settings-compact-panel"><Form.Item label="PT registration no"><Input value={org.professionalTaxNumber} onChange={event => o('professionalTaxNumber', event.target.value)} /></Form.Item></AntCard>
    return <AntCard title="Labour Welfare Fund" size="small" className="settings-compact-panel"><Form component={false} layout="vertical"><Row gutter={16}><Col xs={24} md={8}><Form.Item><AntCheckbox checked={setup.statutory.lwf} onChange={event => u('statutory', 'lwf', event.target.checked)}>Enable LWF</AntCheckbox></Form.Item></Col><Col xs={24} md={8}><Form.Item label="LWF state"><Sel v={setup.statutory.lwfState} set={value => u('statutory', 'lwfState', value)} a={stateOptions} /></Form.Item></Col><Col xs={24} md={8}><Form.Item label="Deduction cycle"><Sel v={setup.statutory.lwfCycle} set={value => u('statutory', 'lwfCycle', value)} a={['Monthly', 'Half-yearly', 'Yearly']} /></Form.Item></Col><Col xs={24} md={8}><Form.Item label="Eligibility wage limit"><Input value={setup.statutory.lwfEligibilityLimit} onChange={event => u('statutory', 'lwfEligibilityLimit', event.target.value.replace(/\D/g, ''))} /></Form.Item></Col><Col xs={24} md={8}><Form.Item label="Employee contribution"><Input value={setup.statutory.lwfEmployeeContribution} onChange={event => u('statutory', 'lwfEmployeeContribution', event.target.value)} /></Form.Item></Col><Col xs={24} md={8}><Form.Item label="Employer contribution"><Input value={setup.statutory.lwfEmployerContribution} onChange={event => u('statutory', 'lwfEmployerContribution', event.target.value)} /></Form.Item></Col></Row></Form></AntCard>
  }
  const renderProfessionalTaxSetup = () => <Card t="Professional Tax">
    <div className="grid"><Chk l="Enable PT" v={setup.statutory.pt} set={value => u('statutory', 'pt', value)} /><F l="Default PT state"><Sel v={setup.statutory.ptState} set={value => u('statutory', 'ptState', value)} a={stateOptions} /></F><F l="Deduction cycle"><Sel v={setup.statutory.ptCycle} set={value => u('statutory', 'ptCycle', value)} a={['Monthly', 'Half-yearly', 'Yearly']} /></F></div>
    <section className="pt-slab-manager"><h3>State-wise tax slab management</h3><div className="grid"><F l="State"><Sel v={ptSlab.state} set={value => setPtSlabField('state', value)} a={stateOptions} /></F><F l="Salary from"><input value={ptSlab.salaryFrom} onChange={event => setPtSlabField('salaryFrom', event.target.value.replace(/\D/g, ''))} /></F><F l="Salary to"><input value={ptSlab.salaryTo} onChange={event => setPtSlabField('salaryTo', event.target.value.replace(/\D/g, ''))} placeholder="No upper limit" /></F><F l="Deduction amount"><input value={ptSlab.deductionAmount} onChange={event => setPtSlabField('deductionAmount', event.target.value.replace(/\D/g, ''))} /></F><F l="Effective from"><input type="date" value={ptSlab.effectiveFrom} onChange={event => setPtSlabField('effectiveFrom', event.target.value)} /></F><F l="Effective to"><input type="date" value={ptSlab.effectiveTo} onChange={event => setPtSlabField('effectiveTo', event.target.value)} /></F><F l="Gender"><Sel v={ptSlab.gender} set={value => setPtSlabField('gender', value)} a={['All', 'Male', 'Female', 'Other']} /></F><Chk l="Active slab" v={ptSlab.active} set={value => setPtSlabField('active', value)} /><F l="Notes" w><input value={ptSlab.notes} onChange={event => setPtSlabField('notes', event.target.value)} placeholder="e.g. February special deduction" /></F><button type="button" onClick={savePtSlab}>{ptSlab.id ? 'Update slab' : 'Add slab'}</button></div><DataTable rows={setup.statutory.ptStateSlabs ?? []} columns={[{ key: 'state', label: 'State' }, { key: 'salaryRange', label: 'Salary Range', value: row => `${row.salaryFrom || '0'} - ${row.salaryTo || 'No limit'}` }, { key: 'deductionAmount', label: 'Deduction' }, { key: 'cycle', label: 'Cycle', value: () => setup.statutory.ptCycle }, { key: 'effective', label: 'Effective', value: row => `${row.effectiveFrom || '-'} to ${row.effectiveTo || 'Open'}` }, { key: 'gender', label: 'Gender' }, { key: 'active', label: 'Status', render: row => row.active ? 'Active' : 'Inactive' }]} actions={row => <span className="row-actions"><button type="button" onClick={() => setPtSlab(row)}>Edit</button><button type="button" className="danger" onClick={() => removePtSlab(row)}>Delete</button></span>} /></section>
  </Card>
  const renderBillingGuide = () => <Modal open={billingGuideOpen} onCancel={() => setBillingGuideOpen(false)} footer={<Button type="primary" onClick={() => setBillingGuideOpen(false)}>Got it</Button>} width={1080} title="Advanced Costing Configuration Guide" className="billing-guide-modal">
    <div className="billing-guide">
      <section className="billing-guide-hero">
        <b>Simple rule</b>
        <p><strong>Line type</strong> decides what the row will read or create. <strong>Match value</strong> must match the selected source. <strong>Base type</strong> decides which amount the calculation uses.</p>
      </section>
      <section>
        <h3>How statutory linking works</h3>
        <p>Salary Components have a field called <strong>Statutory type</strong>. If a billing line uses <strong>Line type = Statutory Type</strong> and <strong>Match value = PF Employer</strong>, the report picks payroll result lines whose salary component is tagged as <strong>PF Employer</strong>.</p>
        <div className="billing-guide-chain"><span>Salary Component EPF_ER</span><span>Statutory type = PF Employer</span><span>Payroll calculates EPF_ER</span><span>Billing line matches PF Employer</span><span>Report uses processed PF amount</span></div>
      </section>
      <section>
        <h3>Field guide</h3>
        <div className="billing-guide-grid">
          <article><b>Rule header</b><p>Contract header. It controls client, work location, effective dates, GST rate, and active status.</p><em>Example: RECL rule from 01-04-2026, all locations, GST 18%.</em></article>
          <article><b>Line type</b><p>What the line reads or creates: total, component, category, statutory type, fixed charge, or commission.</p><em>Use Statutory Type for PF/ESI/TDS/PT.</em></article>
          <article><b>Match value</b><p>The exact source to match. For Statutory Type, it must match the statutory type in Salary Components.</p><em>PF Employer, ESI Employer, EPF_ER, Reimbursement, Insurance.</em></article>
          <article><b>Base type</b><p>The amount used for calculation: matched amount, net pay, gross pay, employer cost, or accumulated billable base.</p><em>Use Processed Amount for PF Employer. Use Billable Salary for service charge.</em></article>
          <article><b>Rate type</b><p>Actual uses the source amount. Percent applies Rate value %. Fixed uses Rate value as amount.</p><em>3.26 means 3.26%. 4.1666667 means 4.1666667%.</em></article>
          <article><b>Flags</b><p>GST applicable controls tax. Include in service-charge base controls whether this line is part of commission base.</p><em>Tick base lines, do not tick the service charge line itself.</em></article>
        </div>
      </section>
      <section>
        <h3>Line type decision table</h3>
        <table><thead><tr><th>Requirement</th><th>Line type</th><th>Match value</th><th>Base type</th></tr></thead><tbody>
          <tr><td>Recover employee payout</td><td>Base Amount</td><td>Total Paid To Employee</td><td>Net Pay</td></tr>
          <tr><td>Recover employer PF</td><td>Statutory Type</td><td>PF Employer</td><td>Processed Amount</td></tr>
          <tr><td>Recover employer ESIC</td><td>Statutory Type</td><td>ESI Employer</td><td>Processed Amount</td></tr>
          <tr><td>Recover exact component</td><td>Payroll Component</td><td>EPF_ER / BASIC / HRA</td><td>Processed Amount</td></tr>
          <tr><td>Bill all reimbursements</td><td>Component Category</td><td>Reimbursement</td><td>Processed Amount</td></tr>
          <tr><td>Add insurance/fixed charge</td><td>Fixed Charge</td><td>Insurance</td><td>Billable Salary</td></tr>
          <tr><td>Add service charge</td><td>Commission</td><td>Service Charges</td><td>Billable Salary</td></tr>
        </tbody></table>
      </section>
      <section>
        <h3>RECL configuration example</h3>
        <table><thead><tr><th>Purpose</th><th>Line type</th><th>Match value</th><th>Base type</th><th>Rate</th><th>Service base</th></tr></thead><tbody>
          <tr><td>Total paid to employee</td><td>Base Amount</td><td>Total Paid To Employee</td><td>Net Pay</td><td>Actual</td><td>Yes</td></tr>
          <tr><td>Employer PF</td><td>Statutory Type</td><td>PF Employer</td><td>Processed Amount</td><td>Actual</td><td>Yes</td></tr>
          <tr><td>PF Admin</td><td>Statutory Type</td><td>PF Employer</td><td>Processed Amount</td><td>4.1666667%</td><td>Yes</td></tr>
          <tr><td>EDLI</td><td>Statutory Type</td><td>PF Employer</td><td>Processed Amount</td><td>4.1666667%</td><td>Yes</td></tr>
          <tr><td>Employer ESIC</td><td>Statutory Type</td><td>ESI Employer</td><td>Processed Amount</td><td>Actual</td><td>Yes</td></tr>
          <tr><td>Insurance</td><td>Fixed Charge</td><td>Insurance</td><td>Billable Salary</td><td>Fixed 0</td><td>Yes</td></tr>
          <tr><td>Service charge</td><td>Commission</td><td>Service Charges</td><td>Billable Salary</td><td>3.26%</td><td>No</td></tr>
        </tbody></table>
        <p><strong>PF Admin / EDLI logic:</strong> Employer PF / 12% * 0.5% = Employer PF * 4.1666667%.</p>
      </section>
      <section>
        <h3>Before saving, check this</h3>
        <ul>
          <li>For PF/ESI/TDS/PT, prefer <strong>Statutory Type</strong>, not component code.</li>
          <li>Match value for Statutory Type must match Salary Component statutory type.</li>
          <li>Use <strong>Processed Amount</strong> for component/statutory/category lines.</li>
          <li>Use <strong>Billable Salary</strong> only for commission/service charge lines.</li>
          <li>Tick <strong>Include in service-charge base</strong> only for lines that should be part of commission base.</li>
          <li>If a value is zero, check whether payroll result contains that component and whether statutory type is maintained correctly.</li>
        </ul>
      </section>
    </div>
  </Modal>
  const renderClientBilling = () => {
    return <AntCard size="small" className="settings-panel settings-table-panel" aria-label="Advanced costing rules">
      <div className="component-table-head"><div><b>Advanced costing rules</b><span>Payroll-output based billing and payroll-cost interpretation layer. Salary components are not changed.</span></div><Space className="settings-master-actions" size={8} wrap><Button className="settings-toolbar-secondary" onClick={() => setBillingGuideOpen(true)}>Configuration guide</Button><AntCheckbox checked={billingEnabled} onChange={event => void toggleBillingModule(event.target.checked)}>Enable module</AntCheckbox><AntCheckbox checked={billingAdvancedEnabled} disabled={!billingEnabled} onChange={event => void toggleAdvancedBilling(event.target.checked)}>Enable advanced costing</AntCheckbox><Button type="primary" disabled={!billingEnabled || !billingAdvancedEnabled || billingAdvancedHeaders.length === 0} onClick={() => { setBillingAdvancedLine({ ...billingAdvancedLine0, headerId: billingAdvancedHeaders[0]?.id || 0 }); setBillingAdvancedLineDrawerOpen(true) }}>Add rule line</Button></Space></div>
      {!billingEnabled && <p className="component-guide"><b>Module disabled</b><span>Enable the module to maintain advanced billing and payroll cost rules.</span></p>}
      {billingEnabled && !billingAdvancedEnabled && <p className="component-guide"><b>Advanced costing disabled</b><span>Enable advanced costing when billing should be calculated from processed payroll output such as net pay, employer PF, ESIC, insurance, service charge, and GST.</span></p>}
      {billingEnabled && billingAdvancedEnabled && <><DataTable rows={billingAdvancedHeaders.filter(row => row.isActive)} emptyText="No advanced costing rule header. Create a standard template to start." exportFileName="client-billing-advanced-headers" columns={[{ key: 'ruleName', label: 'Rule' }, { key: 'clientName', label: 'Client' }, { key: 'workLocationName', label: 'Work location', value: row => row.workLocationName || 'All locations' }, { key: 'gstRatePercent', label: 'GST %', value: row => `${row.gstRatePercent}%` }, { key: 'effectiveFrom', label: 'From', value: row => String(row.effectiveFrom).slice(0, 10) }, { key: 'effectiveTo', label: 'To', value: row => row.effectiveTo ? String(row.effectiveTo).slice(0, 10) : 'Open' }]} />
        <DataTable rows={billingAdvancedLines.filter(row => row.isActive)} emptyText="No advanced rule lines added." exportFileName="client-billing-advanced-lines" actions={row => <Button size="small" type="primary" onClick={() => { setBillingAdvancedLine(row); setBillingAdvancedLineDrawerOpen(true) }}>Edit</Button>} columns={[{ key: 'ruleName', label: 'Rule' }, { key: 'displayGroup', label: 'Group' }, { key: 'lineType', label: 'Line type' }, { key: 'matchValue', label: 'Match' }, { key: 'baseType', label: 'Base type' }, { key: 'rateType', label: 'Rate type' }, { key: 'rateValue', label: 'Rate' }, { key: 'taxApplicable', label: 'GST', value: row => row.taxApplicable ? 'Yes' : 'No' }, { key: 'commissionApplicable', label: 'Service base', value: row => row.commissionApplicable ? 'Yes' : 'No' }]} /></>}
      {renderBillingGuide()}
      {billingAdvancedLineDrawerOpen && <div className="component-drawer-backdrop" onClick={() => setBillingAdvancedLineDrawerOpen(false)}><aside className="component-drawer" role="dialog" aria-modal="true" aria-label="Advanced costing rule line" onClick={event => event.stopPropagation()}><header><div><span className="eyebrow purple">Advanced costing</span><h3>{billingAdvancedLine.id ? 'Edit rule line' : 'Add rule line'}</h3><p>Rules are applied on processed payrun lines only. Payroll calculation remains untouched.</p></div><button type="button" onClick={() => setBillingAdvancedLineDrawerOpen(false)}>x</button></header><div className="component-drawer-form"><div className="component-drawer-note">Line type decides what the rule reads or creates. Match value must match that source. For Statutory Type, match value must match the Statutory type maintained in Salary Components.</div><InfoField label="Rule header" help="Contract header. It decides client, work location, effective dates, and GST rate."><Sel v={billingAdvancedLine.headerId || ''} set={value => setBillingAdvancedLine(current => ({ ...current, headerId: Number(refId(value) || 0) }))} a={billingAdvancedHeaders.map(item => `${item.id}:${item.ruleName} - ${item.clientName}`)} /></InfoField><InfoField label="Line type" help="What this line reads or creates: payroll totals, exact component, component category, statutory identity, fixed charge, or commission/service charge."><Sel v={billingAdvancedLine.lineType} set={value => setBillingAdvancedLine(current => ({ ...current, lineType: value }))} a={['Base Amount', 'Payroll Component', 'Component Category', 'Statutory Type', 'Fixed Charge', 'Commission']} /></InfoField><InfoField label="Match value" help="Important: for Statutory Type, this must match the Statutory type in Salary Components, such as PF Employer or ESI Employer."><Input value={billingAdvancedLine.matchValue} onChange={event => setBillingAdvancedLine(current => ({ ...current, matchValue: event.target.value }))} placeholder="PF Employer / ESI Employer / EPF_ER" /></InfoField><InfoField label="Base type" help="Processed Amount uses matched payroll line. Net Pay/Gross Pay use payrun totals. Billable Salary uses prior lines marked as service-charge base."><Sel v={billingAdvancedLine.baseType} set={value => setBillingAdvancedLine(current => ({ ...current, baseType: value }))} a={['Processed Amount', 'Net Pay', 'Gross Pay', 'Employer Cost', 'Billable Salary']} /></InfoField><InfoField label="Rate type" help="Actual takes the source amount as-is. Percent applies Rate value %. Fixed uses Rate value as absolute amount."><Sel v={billingAdvancedLine.rateType} set={value => setBillingAdvancedLine(current => ({ ...current, rateType: value }))} a={['Actual', 'Percent', 'Fixed']} /></InfoField><InfoField label="Rate value" help="Only used for Percent or Fixed. Example: 3.26 for service charge, 4.1666667 for PF admin based on employer PF."><Input type="number" min={0} step="0.01" value={billingAdvancedLine.rateValue} onChange={event => setBillingAdvancedLine(current => ({ ...current, rateValue: Number(event.target.value || 0) }))} /></InfoField><InfoField label="Display group" help="Report grouping label, for example Employer statutory, PF Admin, EDLI, Insurance, Service charges."><Input value={billingAdvancedLine.displayGroup} onChange={event => setBillingAdvancedLine(current => ({ ...current, displayGroup: event.target.value }))} /></InfoField><InfoField label="Sort order" help="Controls calculation and display order. Commission should usually come after all base lines."><Input type="number" value={billingAdvancedLine.sortOrder} onChange={event => setBillingAdvancedLine(current => ({ ...current, sortOrder: Number(event.target.value || 100) }))} /></InfoField><InfoField label="Flags" help="GST applies tax on this line. Service-charge base means this line amount will be included before calculating commission."><Space direction="vertical"><AntCheckbox checked={billingAdvancedLine.taxApplicable} onChange={event => setBillingAdvancedLine(current => ({ ...current, taxApplicable: event.target.checked }))}>GST applicable</AntCheckbox><AntCheckbox checked={billingAdvancedLine.commissionApplicable} onChange={event => setBillingAdvancedLine(current => ({ ...current, commissionApplicable: event.target.checked }))}>Include in service-charge base</AntCheckbox><AntCheckbox checked={billingAdvancedLine.isActive} onChange={event => setBillingAdvancedLine(current => ({ ...current, isActive: event.target.checked }))}>Active</AntCheckbox></Space></InfoField></div><footer><button type="button" className="secondary" onClick={() => setBillingAdvancedLineDrawerOpen(false)}>Cancel</button><button type="button" onClick={() => void saveAdvancedLine()}>Save rule line</button></footer></aside></div>}
    </AntCard>
  }
  const componentRows = setup.salaryComponents.filter(item => item.category === componentTab)
  const renderComponentDrawer = () => componentEditor ? <SalaryComponentEditor value={component}
    categoryPicker={componentEditor.onCreated ? { options: componentTabs, onChange: category => setComponent(current => ({ ...current, ...newComponentClassification(category) })) } : undefined}
    clientId={session?.user.clientId || undefined}
    original={setup.salaryComponents.find(item => item.id === component.id)} components={setup.salaryComponents}
    usedBy={setup.salaryStructures.filter(item => item.lines.some(line => String(line.componentId) === String(component.id))).map(item => item.name)}
    saving={componentSaving} onChange={setComponent} onSave={saveComponent} onClose={() => { if (!componentSaving) setComponentEditor(null) }} /> : null


  const pfPolicyTab = tab === 'Statutory Setup' && statutoryTab === 'PF Policy Versions'
  if (!managesOwnData && loadGroup !== 'Payslip Templates' && loadedScope !== dataScope) return loadError
    ? <Alert type="error" message={loadError} action={<Button onClick={() => void load()}>Retry</Button>} />
    : <div role="status">Loading settings…</div>
  return <form id={settingsFormId} className={pfPolicyTab ? 'pf-policy-settings-page' : undefined} onSubmit={event => { if (managesOwnData || pfPolicyTab || tab === 'Salary Templates' || tab === 'Payslip Templates' && payslip.theme === excelPayslipTheme) event.preventDefault(); else void saveAll(event) }}>
    {tab === 'Organization' && <AntCard size="small" className="settings-panel organization-settings-page" aria-label="Organization configuration"><PageTabs items={organizationTabs} value={organizationTab} onChange={setOrganizationTab} label="Organization sections" />{renderOrganizationBody()}</AntCard>}
    {tab === 'Clients' && <>
      <AntCard size="small" className="settings-panel settings-table-panel" aria-label="Client master">
        <div className="component-table-head">
          <div><b>Client master</b><span>Maintain client accounts used across payroll, attendance, billing, and reports.</span></div>
          <Space className="settings-master-actions" size={8} wrap>
            <Button className="settings-toolbar-secondary" icon={<DownloadOutlined />} onClick={downloadClientTemplate}>Template</Button>
            <label className={`settings-upload-action ${!clientTemplateDownloaded ? 'disabled' : ''}`} title={clientTemplateDownloaded ? 'Upload Excel or CSV' : 'Download template first'}>
              <input type="file" disabled={!clientTemplateDownloaded} accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => { void uploadClients(event.target.files?.[0] ?? null); event.currentTarget.value = '' }} />
              <UploadOutlined />
              Bulk upload
            </label>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => { setClient(client0); setClientDrawerOpen(true) }}>Add client</Button>
          </Space>
        </div>
        <DataTable rows={clients.filter(item => item.isActive)} actions={row => <Space size={6}><Button size="small" type="primary" onClick={() => { setClient(row); setClientDrawerOpen(true) }}>Edit</Button><Button size="small" danger onClick={() => void deleteClient(row)}>Delete</Button></Space>} columns={[{ key: 'name', label: 'Client', render: item => <span className="client-master-name">{item.logoDataUrl ? <img src={item.logoDataUrl} alt="" /> : <b>{item.name.slice(0, 1).toUpperCase()}</b>}<span>{item.name}</span></span> }, { key: 'code', label: 'Code' }, { key: 'subdomain', label: 'Portal', value: item => item.subdomain ? `${item.subdomain}.frevone.frevo.co.in` : 'Not configured' }, { key: 'contactPerson', label: 'Contact' }, { key: 'email', label: 'Email' }, { key: 'isActive', label: 'Status', render: item => item.isActive ? 'Active' : 'Inactive' }]} />
      </AntCard>
      <Drawer className="settings-master-drawer client-master-drawer" title={<div className="settings-drawer-title"><span>Client</span><h3>{client.id ? 'Edit client' : 'Add client'}</h3><p>Maintain client account details used across payroll, attendance, billing, and reports.</p></div>} open={clientDrawerOpen} width={760} onClose={() => { setClientDrawerOpen(false); setClient(client0) }} destroyOnClose>
        <Form component="div" layout="vertical" className="settings-quick-form"><Form.Item label="Client logo"><FileDropZone accept="image/png,image/jpeg,image/webp" title="Drop client logo here or browse" hint="PNG, JPG or WebP, up to 1 MB. This logo appears on the client portal." onFile={uploadClientLogo} preview={client.logoDataUrl ? <img className="client-logo-preview" src={client.logoDataUrl} alt="Client logo preview" /> : undefined} />{client.logoDataUrl && <Button className="client-logo-remove" onClick={() => setClient({ ...client, logoDataUrl: '' })}>Remove logo</Button>}</Form.Item><Form.Item label="Client name" required><Input value={client.name} onChange={event => setClient({ ...client, name: event.target.value })} /></Form.Item><Form.Item label="Client code"><Input value={client.code} onChange={event => setClient({ ...client, code: event.target.value })} /></Form.Item><Form.Item label="Portal subdomain" extra={<span>Unique short name for this client portal, e.g. <b>acme</b> opens <b>acme.frevone.frevo.co.in</b>. Configure wildcard DNS and HTTPS for <code>*.frevone.frevo.co.in</code>.</span>}><Input addonAfter=".frevone.frevo.co.in" value={client.subdomain} onChange={event => setClient({ ...client, subdomain: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="acme" maxLength={63} /></Form.Item><Form.Item label="Contact person"><Input value={client.contactPerson} onChange={event => setClient({ ...client, contactPerson: event.target.value })} /></Form.Item><Form.Item label="Email"><Input value={client.email} onChange={event => setClient({ ...client, email: event.target.value })} /></Form.Item><Form.Item label="Phone"><Input value={client.phone} onChange={event => setClient({ ...client, phone: event.target.value })} /></Form.Item><Form.Item label="Address"><Input value={client.address} onChange={event => setClient({ ...client, address: event.target.value })} /></Form.Item><Divider /><Row justify="end"><Space><Button onClick={() => setClient(client0)}>Reset</Button><Button type="primary" onClick={saveClient}>{client.id ? 'Update client' : 'Add client'}</Button></Space></Row></Form>
      </Drawer>
    </>}
    {tab === 'Work Locations' && <><AntCard size="small" className="settings-panel settings-table-panel" aria-label="Work-location master"><div className="component-table-head"><div><b>Work-location master</b><span>Maintain operating locations, state/city, GST, and primary-location flags.</span></div><Space className="settings-master-actions" size={8} wrap><Button onClick={() => openLocationRules()}>Salary component rules</Button><Button className="settings-toolbar-secondary" icon={<DownloadOutlined />} onClick={downloadLocationTemplate}>Template</Button><label className={`settings-upload-action ${!locationTemplateDownloaded ? 'disabled' : ''}`} title={locationTemplateDownloaded ? 'Upload Excel or CSV' : 'Download template first'}><input type="file" disabled={!locationTemplateDownloaded} accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => { void uploadWorkLocations(event.target.files?.[0] ?? null); event.currentTarget.value = '' }} /><UploadOutlined />Bulk upload</label><Button type="primary" icon={<PlusOutlined />} onClick={() => { setLocation(newLocation); setLocationDrawerOpen(true) }}>Add work location</Button></Space></div><DataTable rows={locations.filter(item => item.isActive && (!requestedLocationClient || item.clientId === requestedLocationClient.id))} columns={[{ key: 'clientName', label: 'Client', value: row => row.clientName || clients.find(item => item.id === row.clientId)?.name || '-' }, { key: 'name', label: 'Location' }, { key: 'city', label: 'City' }, { key: 'state', label: 'State' }, { key: 'salaryCityCategory', label: 'Salary city category', value: row => row.salaryCityCategoryError ? 'Unavailable' : salaryCityCategoryLabel(row.salaryCityCategory) }, { key: 'postalCode', label: 'PIN' }, { key: 'gstin', label: 'GST Number' }, { key: 'isPrimary', label: 'Primary', render: item => item.isPrimary ? 'Yes' : 'No' }]} actions={row => <Space size={6}><Button size="small" type="primary" onClick={() => { setLocation(row); setLocationDrawerOpen(true) }}>Edit</Button><Button size="small" onClick={() => openLocationRules(row.clientId, row.id)}>Salary rules</Button><Button size="small" danger onClick={() => void deleteLocation(row)}>Delete</Button></Space>} /></AntCard><Drawer className="settings-master-drawer work-location-master-drawer" title={<div className="settings-drawer-title"><span>Work location</span><h3>{location.id ? 'Edit work location' : 'Add work location'}</h3><p>Maintain client location, address, GST, and primary-location details.</p></div>} open={locationDrawerOpen} width="min(760px, 100vw)" contentWrapperStyle={{ maxWidth: '100vw' }} onClose={() => { setLocationDrawerOpen(false); setLocation(location0) }} destroyOnClose><Form component="div" layout="vertical" className="settings-quick-form"><Form.Item label="Client" required><Sel v={location.clientId || ''} set={applyLocationClient} a={clients.map(clientChoice)} /></Form.Item><Form.Item label="Location name" required><Input value={location.name} onChange={event => setLocation({ ...location, name: event.target.value })} placeholder="Head Office / WFH - Employee Name" /></Form.Item><Row gutter={12}><Col xs={24} md={12}><Form.Item label="State"><Sel v={location.state} set={value => setLocation({ ...location, state: value, city: '' })} a={stateOptions} /></Form.Item></Col><Col xs={24} md={12}><Form.Item label="City"><CitySelectWithAdd value={location.city} stateName={location.state} options={cityOptions(location.state)} onChange={value => setLocation({ ...location, city: value })} onAddCity={addCityForSelectedState} /></Form.Item></Col></Row><Row gutter={12}><Col xs={24} md={12}><WorkLocationSalaryCategory value={location.salaryCityCategory} error={location.salaryCityCategoryError} onChange={value => setLocation({ ...location, salaryCityCategory: value })} /></Col></Row><Row gutter={12}><Col xs={24} md={12}><Form.Item label="PIN code"><Input value={location.postalCode} onChange={event => setLocation({ ...location, postalCode: event.target.value.replace(/\D/g, '').slice(0, 6) })} /></Form.Item></Col><Col xs={24} md={12}><Form.Item label="GST Number"><Input value={location.gstin} onChange={event => setLocation({ ...location, gstin: event.target.value.toUpperCase() })} /></Form.Item></Col></Row><Form.Item label="Address"><Input value={location.address} onChange={event => setLocation({ ...location, address: event.target.value })} /></Form.Item><Form.Item><Space direction="vertical"><AntCheckbox checked={location.isPrimary} onChange={event => setLocation({ ...location, isPrimary: event.target.checked })}>Primary work location</AntCheckbox><AntCheckbox checked={location.isActive} onChange={event => setLocation({ ...location, isActive: event.target.checked })}>Active</AntCheckbox></Space></Form.Item><Divider />{location.id > 0 && <Button onClick={() => openLocationRules(location.clientId, location.id)}>Salary component rules</Button>}<Row justify="end"><Space><Button onClick={() => setLocation(location0)}>Reset</Button><Button type="primary" onClick={saveLocation}>{location.id ? 'Update location' : 'Add location'}</Button></Space></Row></Form></Drawer></>}
    <Drawer title="Location rules" open={!!locationRulesTarget} width="min(1180px, 100vw)" contentWrapperStyle={{ maxWidth: '100vw' }} onClose={closeLocationRules} maskClosable={!locationRulesSaving} closable={!locationRulesSaving} destroyOnClose>
      {locationRulesTarget && <><Form component="div" layout="vertical"><Form.Item label="Client">{payslipFixedClientId || locationRulesTarget.componentIds ? <Tag>{clients.find(item => item.id === locationRulesTarget.clientId)?.name || `Client #${locationRulesTarget.clientId}`}</Tag> : <Sel v={locationRulesTarget.clientId || ''} set={value => { if (!locationRulesSaving && (!locationRulesDirty || window.confirm('Discard unsaved location salary rules?'))) { setLocationRulesDirty(false); setLocationRulesTarget({ clientId: Number(refId(value)) }) } }} a={clients.map(clientChoice)} />}</Form.Item></Form><LocationSalaryRulesEditor key={locationRulesTarget.clientId} clientId={locationRulesTarget.clientId} workLocationId={locationRulesTarget.workLocationId} componentIds={locationRulesTarget.componentIds} templateLines={locationRulesTarget.templateLines} templateId={locationRulesTarget.templateId} templates={salaryTemplatesForVisibleClients(setup.salaryStructures, activeClientIds)} locations={locations} components={setup.salaryComponents} onDirtyChange={setLocationRulesDirty} onBusyChange={setLocationRulesSaving} /></>}
    </Drawer>
    {tab === 'Dropdown Masters' && <>
      <AntCard size="small" className="settings-panel settings-table-panel" aria-label="Dropdown value register">
        <div className="component-table-head">
          <div><b>Dropdown master</b><span>Maintain reusable departments, designations, states, cities, grades, and work-week patterns.</span></div>
          <Space className="settings-master-actions" size={8} wrap>
            <Button className="settings-toolbar-secondary" icon={<DownloadOutlined />} onClick={downloadDropTemplate}>Template</Button>
            <label className={`settings-upload-action ${!dropTemplateDownloaded ? 'disabled' : ''}`} title={dropTemplateDownloaded ? 'Upload Excel or CSV' : 'Download template first'}>
              <input type="file" disabled={!dropTemplateDownloaded} accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => { void uploadDrops(event.target.files?.[0] ?? null); event.currentTarget.value = '' }} />
              <UploadOutlined />Bulk upload
            </label>
            {selectedDropType === 'Work Week' && <Button className="settings-toolbar-secondary" onClick={() => void seedWorkWeekPatterns()}>Load common patterns</Button>}
            <Button type="primary" icon={<PlusOutlined />} onClick={() => { setDrop({ ...drop0, type: selectedDropType, clientId: isClientScopedDropdown(selectedDropType) ? clients[0]?.id || 0 : 0 }); setDropState(''); setDropDrawerOpen(true) }}>Add value</Button>
          </Space>
        </div>
        <Form component="div" layout="vertical" className="dropdown-master-filter">
          <Form.Item label="Master type"><Sel v={selectedDropType} set={changeDropType} a={dropTypes} /></Form.Item>
          {selectedDropType === 'City' && <Form.Item label="State"><Sel v={dropState} set={value => { setDropState(value); setDrop({ ...drop, type: 'City' }) }} a={stateOptions} /></Form.Item>}
          <span>{visibleDrops.length} active value{visibleDrops.length === 1 ? '' : 's'}</span>
        </Form>
        <DataTable rows={visibleDrops} actions={row => <Space size={6}><Button size="small" type="primary" onClick={() => editDrop(row)}>Edit</Button><Button size="small" danger onClick={() => void deleteDrop(row)}>Delete</Button></Space>} columns={[{ key: 'master', label: 'Master', value: row => isCityType(row.type) ? 'City' : row.type }, { key: 'clientId', label: 'Scope', value: row => Number(row.clientId || 0) ? clientName(row.clientId) : 'Global' }, { key: 'state', label: 'State', value: row => cityState(row.type) || '-' }, { key: 'value', label: 'Value' }, { key: 'isActive', label: 'Status', render: item => item.isActive ? 'Active' : 'Inactive' }]} />
      </AntCard>
      <Drawer className="settings-master-drawer dropdown-master-drawer" title={<div className="settings-drawer-title"><span>{selectedDropType === 'Work Week' ? 'Work week pattern' : 'Dropdown master'}</span><h3>{drop.id ? 'Edit dropdown value' : 'Add dropdown value'}</h3><p>{selectedDropType === 'Work Week' ? 'Maintain weekly off rules used by attendance policy, review, payroll attendance, and reports.' : 'Maintain reusable values for departments, designations, states, cities, grades, travel types, and work weeks.'}</p></div>} open={dropDrawerOpen} width={760} onClose={() => { setDropDrawerOpen(false); setDrop({ ...drop0, type: drop.type, clientId: isClientScopedDropdown(drop.type) ? drop.clientId : 0 }); setDropState('') }} destroyOnClose><Form component="div" layout="vertical" className="settings-quick-form"><Form.Item label="Master type" required><Sel v={selectedDropType} set={changeDropType} a={dropTypes} /></Form.Item>{isClientScopedDropdown(selectedDropType) && <Form.Item label="Client" required><Sel v={drop.clientId || ''} set={value => setDrop({ ...drop, clientId: Number(refId(value) || 0) })} a={clients.map(clientChoice)} /></Form.Item>}{selectedDropType === 'City' && <Form.Item label="State" required><Sel v={dropState} set={value => { setDropState(value); setDrop({ ...drop, type: 'City' }) }} a={stateOptions} /></Form.Item>}{selectedDropType === 'Work Week' ? <WorkWeekMasterFields drop={drop} setDrop={setDrop} /> : <Form.Item label={selectedDropType === 'City' ? 'City' : 'Value'} required><Input value={drop.value} onChange={event => setDrop({ ...drop, value: event.target.value })} placeholder={selectedDropType === 'City' ? 'e.g. Bengaluru / Pune' : selectedDropType === 'Employee Grade' ? 'e.g. G1 / Supervisor' : selectedDropType === 'Travel Type' ? 'e.g. Domestic official travel' : 'e.g. Finance / Manager'} /></Form.Item>}<Form.Item><AntCheckbox checked={drop.isActive} onChange={event => setDrop({ ...drop, isActive: event.target.checked })}>Active</AntCheckbox></Form.Item><Divider /><Row justify="end"><Space><Button onClick={() => { setDrop({ ...drop0, type: drop.type, clientId: isClientScopedDropdown(drop.type) ? drop.clientId : 0 }); setDropState('') }}>Reset</Button><Button type="primary" style={drop.id ? { background: '#f59e0b', borderColor: '#f59e0b' } : undefined} onClick={saveDrop}>{drop.id ? 'Update value' : 'Add value'}</Button></Space></Row></Form></Drawer>
    </>}
    {tab === 'Tax Engine' && <TaxEngineManager clients={clients} onMessage={notifyFromChild} mode="company" />}
    {tab === 'Statutory Setup' && <><PageTabs items={statutoryTabs} value={statutoryTab} onChange={setStatutoryTab} label="Statutory setup sections" />{statutoryTab === 'Income Tax Rules' ? <TaxEngineManager clients={clients} onMessage={notifyFromChild} mode="statutory" /> : statutoryTab === 'PF Policy Versions' ? <PfPolicyVersions showFixedClientChip={!clientScopedAdmin} clients={clients} components={setup.salaryComponents} templates={setup.salaryStructures} onMessage={notifyFromChild} /> : renderProfessionalTaxSetup()}</>}
    {tab === 'Client Billing Configuration' && renderClientBilling()}
    {tab === 'Travel & Expense Policies' && <TravelExpensePolicySettings />}
    {tab === 'Notifications' && <NotificationSettings />}
    {tab === 'AI Integration' && <AiIntegrationSettings />}
    {tab === 'Scheduled Jobs' && <ScheduledJobsManager />}
    {tab === 'Attachments' && <AttachmentSettings />}
    {tab === 'Salary Components' && <Card t="Salary components"><PageTabs items={componentTabs} value={componentTab} onChange={item => { setComponentTab(item); setComponent(normalizeComponentForUi({ ...component0, category: item })); setComponentEditor(null) }} label="Salary component categories" getLabel={item => `${item}s`} /><div className="component-table-head"><div><b>{componentTab}s</b><span>Maintain salary component formulas, flags, and payroll order.</span></div><Space className="settings-master-actions" size={8} wrap><Button className="settings-toolbar-secondary" icon={<DownloadOutlined />} onClick={downloadSalaryComponentTemplate}>Template</Button><label className={`settings-upload-action ${!componentTemplateDownloaded ? 'disabled' : ''}`} title={componentTemplateDownloaded ? 'Upload Excel or CSV' : 'Download template first'}><input type="file" disabled={!componentTemplateDownloaded} accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => { void uploadSalaryComponents(event.target.files?.[0] ?? null); event.currentTarget.value = '' }} /><UploadOutlined />Bulk upload</label><Button type="primary" icon={<PlusOutlined />} disabled={componentSaving} onClick={() => openNewComponent(componentTab)}>Add {componentTab}</Button></Space></div><DataTable rows={componentRows} actions={row => <span className="row-actions"><button type="button" onClick={() => editComponent(row)}>Edit</button><button type="button" className="danger" disabled={componentSaving} onClick={() => void deleteComponent(row)}>Delete</button></span>} emptyText={`No ${componentTab.toLowerCase()} components configured yet.`} exportFileName={`salary-${componentTab.toLowerCase()}-components`} columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'componentType', label: 'Type' }, { key: 'componentRole', label: 'Role' }, { key: 'statutoryType', label: 'Statutory', render: item => item.statutoryType && item.statutoryType !== 'None' ? item.statutoryType : '-' }, { key: 'calculationType', label: 'Calculation' }, { key: 'payType', label: 'Pay Type' }, { key: 'priority', label: 'Priority' }, { key: 'locked', label: 'Lock', render: item => componentUsed(item.id, setup) ? 'Locked' : 'Open' }, { key: 'active', label: 'Status', render: item => item.active ? 'Active' : 'Inactive' }]} /></Card>}
    {tab === 'Salary Templates' && <SalaryTemplateDesigner onRefreshReferences={() => void load()} fixedClientId={clientScopedAdmin ? Number(session?.user.clientId || 0) : undefined} initialClientId={Number(searchParams.get('clientId')) || undefined} clients={clients} employees={employees} employeesLoaded={employeeReferencesLoaded} locations={locations} canCreateComponentMasters={canCreateSharedSalaryMaster} onCreateComponent={canCreateSharedSalaryMaster ? openNewComponent : undefined} onOpenLocationSalaryRules={(id, componentIds, templateLines, templateId) => openLocationRules(id, undefined, componentIds, templateLines, templateId)} components={setup.salaryComponents} structure={structure} setStructure={setStructure} templates={salaryTemplatesForVisibleClients(setup.salaryStructures, activeClientIds)} onTemplateDeleted={id => {
      setSetup(current => ({ ...current, salaryStructures: current.salaryStructures.filter(item => item.id !== id) }))
      notify('Salary template deleted.')
    }} saveTemplate={saveStructure} saving={templateSaving} templateDownloaded={salaryTemplateDownloaded} onDownloadTemplate={downloadSalaryTemplateTemplate} onUploadTemplate={uploadSalaryTemplates} />}
    {tab === 'Payslip Templates' && <AntCard size="small" className="settings-panel payslip-settings-workspace">
      <PageHeaderPortal slot="payslip-settings-client-controls"><label className="payslip-settings-client-control"><span>Client</span><AntSelect aria-label="Payslip setup client" value={payslipClientId || undefined} disabled={payslipSaving || !payslipReady || !!payslipFixedClientId} placeholder="Select client" {...clientSelectProps(clients.map(item => ({ ...clientChoice(item), available: payslipReadyClientIds.has(item.id), hint: payslipReadyClientIds.has(item.id) ? 'Salary template configured' : 'Create salary template first' })))} onChange={value => selectPayslipClient(String(value))} /></label></PageHeaderPortal>
      <PageHeaderPortal slot="payslip-settings-page-controls"><Space wrap>{payslipFixedClientId > 0 && <Tag color={canCreatePayslip ? "green" : undefined}>{canCreatePayslip ? "Salary template configured" : "Salary template needed"}</Tag>}<Button icon={<CopyOutlined />} disabled={payslipSaving || !canCreatePayslip || !setup.payslipTemplates.length} onClick={() => setPayslipCopyDialog({})}>Create similar</Button><Button type="primary" icon={<PlusOutlined />} disabled={payslipSaving || !canCreatePayslip} onClick={() => { setPayslipCopySeed(null); setPayslip(newExcelPayslipDraft(String(payslipClientId))); setPayslipDesignRevision(current => current + 1) }}>New template</Button></Space></PageHeaderPortal>
      {!payslipClientId && <Alert type="info" showIcon message="Select a client above to configure its payslip." />}
      {payslipClientId > 0 && !payslipReadyClientIds.has(payslipClientId) && <Alert type="info" showIcon message="Create this client’s salary template first" description="Payslip fields and amounts come after its salary template is configured." action={<Button href={`/settings/salary-templates?clientId=${payslipClientId}`}>Open salary templates</Button>} />}
      {payslipClientId > 0 && (canCreatePayslip || payslip.id > 0) && <section className="payslip-template-settings-form">
        <div className="grid">
          <F l="Template name"><input disabled={payslipSaving} value={payslip.name} onChange={event => setPayslip({ ...payslip, name: event.target.value })} /></F>
          <F l="Theme"><SearchSelect value={payslip.theme} disabled={payslipSaving || managedPayslip} onChange={value => { setPayslipCopySeed(null); setPayslip({ ...payslip, theme: value }) }} options={['Classic', 'Modern', 'Compact', excelPayslipTheme].map(value => ({ value, label: value }))} /></F>
          <F l="Show logo"><input type="checkbox" disabled={payslipSaving} checked={payslip.showLogo} onChange={event => setPayslip({ ...payslip, showLogo: event.target.checked })} /></F>
          <F l="Show client"><input type="checkbox" disabled={payslipSaving} checked={payslip.showClient} onChange={event => setPayslip({ ...payslip, showClient: event.target.checked })} /></F>
          <F l="Show YTD"><input type="checkbox" disabled={payslipSaving} checked={payslip.showYtd} onChange={event => setPayslip({ ...payslip, showYtd: event.target.checked })} /></F>
          <F l="Show bank info"><input type="checkbox" disabled={payslipSaving} checked={payslip.showBank} onChange={event => setPayslip({ ...payslip, showBank: event.target.checked })} /></F>
          <F l="Active"><input type="checkbox" disabled={payslipSaving} checked={payslip.active} onChange={event => setPayslip({ ...payslip, active: event.target.checked })} /></F>
          <F l="Footer note" w><input disabled={payslipSaving} value={payslip.note} onChange={event => setPayslip({ ...payslip, note: event.target.value })} /></F>
          {payslip.theme !== excelPayslipTheme && <button type="button" disabled={payslipSaving || !payslipReady} onClick={() => void savePayslip()}>{payslipSaving ? 'Saving...' : 'Add / Update template'}</button>}
        </div>
        {payslip.theme === excelPayslipTheme
          ? <ExcelPayslipDesignEditor key={refId(payslip.clientId) + ':' + payslip.id + ':' + payslipDesignRevision} template={{ ...payslip, clientId: payslipClientId, theme: 'Excel Payslip' }} copySeed={payslip.id === 0 ? payslipCopySeed ?? undefined : undefined} salaryTemplates={payslipSalaryTemplates} components={setup.salaryComponents} clients={clients} organizationName={org.name} logoDataUrl={org.logoDataUrl} onBusyChange={setPayslipSaving} onSaved={saved => void onPayslipDesignSaved(saved)} />
           : <>
            <div className="payslip-design-simulator-toolbar"><label><span>Salary template for simulation</span><AntSelect aria-label="Legacy payslip simulation salary template" value={legacyPayslipSalary ? String(legacyPayslipSalary.id) : undefined} showSearch optionFilterProp="label" placeholder="Select salary template / location" options={payslipSalaryTemplates.map(value => ({ value: String(value.id), label: value.name }))} onChange={setLegacyPayslipSalaryId} /></label><Button type="primary" disabled={!legacyPayslipSalary || payslipSaving} onClick={() => setLegacyPayslipSimulationOpen(true)}>Simulate & preview payslip</Button></div>
            <details className="payslip-legacy-layout-sample"><summary>Legacy layout sample (synthetic values)</summary>{legacyPayslipSample(payslip)}</details>
            {legacyPayslipSimulationOpen && legacyPayslipSalary && <PayrollSimulation template={legacyPayslipSalary} components={setup.salaryComponents} clients={clients} fixedClientId={payslipClientId} onClose={() => setLegacyPayslipSimulationOpen(false)} />}
          </>}
      </section>}
      <Divider orientation="left">Saved payslip designs</Divider>
      <DataTable rows={savedPayslipRows} actionsWidth={285} actions={row => <Space wrap size={6}>
        <Button size="small" disabled={payslipSaving} onClick={() => { setPayslipCopySeed(null); setPayslip(row); setPayslipDesignRevision(current => current + 1) }}>Edit</Button>
        <Button size="small" icon={<EyeOutlined />} onClick={() => setPreviewPayslipId(row.id)}>Preview</Button>
        <Button size="small" icon={<CopyOutlined />} disabled={payslipSaving || !canCreatePayslip} onClick={() => setPayslipCopyDialog({ sourceId: row.id })}>Create similar</Button>
      </Space>} columns={[{ key: 'name', label: 'Template' }, { key: 'clientId', label: 'Client', value: row => clientName(row.clientId) }, { key: 'theme', label: 'Theme' }, { key: 'active', label: 'Status', render: item => item.active ? 'Active' : 'Inactive' }]} />
      {previewPayslip && <Modal open title={`Preview · ${previewPayslip.name}`} width={850} onCancel={() => setPreviewPayslipId(null)} footer={<Button onClick={() => setPreviewPayslipId(null)}>Close</Button>}>
        <p>{clientName(previewPayslip.clientId)} · Sample payslip with illustrative values</p>
        {previewPayslip.theme === excelPayslipTheme
          ? <SavedPayslipDesignSample key={previewPayslip.id} clientId={Number(refId(previewPayslip.clientId))} templateId={previewPayslip.id} />
          : legacyPayslipSample(previewPayslip)}
      </Modal>}
      <PayslipTemplateCopyDialog open={!!payslipCopyDialog} initialSourceId={payslipCopyDialog?.sourceId} templates={setup.payslipTemplates.filter(item => !item.clientId || activeClientIds.has(refId(item.clientId)))} clients={clients} targetClientIds={[...payslipReadyClientIds]} targetClientId={payslipClientId} fixedTargetClientId={payslipFixedClientId || undefined} onClose={() => setPayslipCopyDialog(null)} onUse={(draft, seed) => { setPayslip(draft); setPayslipCopySeed(seed); setPayslipDesignRevision(current => current + 1); setPayslipCopyDialog(null); notify('Independent payslip draft created. Review it and save, or edit it first.') }} />
    </AntCard>}
    {!pfPolicyTab && !['Clients', 'Client Billing Configuration', 'Travel & Expense Policies', 'Notifications', 'AI Integration', 'Attendance API Integrator', 'Scheduled Jobs', 'Attachments', 'Salary Components', 'Salary Templates', 'Payslip Templates', 'Work Locations', 'Dropdown Masters', 'ESS Settings'].includes(tab) && <PageFooterPortal><div className="actions"><p>Structures are client-wise. Components are global.</p><button form={settingsFormId} disabled={saving}>{saving ? 'Saving...' : 'Save settings'}</button></div></PageFooterPortal>}
    <BulkUploadProgressModal open={clientUpload.open} title="Client bulk upload" state={clientUpload.state} percent={clientUpload.percent} summary={clientUpload.summary} onClose={() => setClientUpload(current => ({ ...current, open: false }))} />
    <BulkUploadProgressModal open={locationUpload.open} title="Work-location bulk upload" state={locationUpload.state} percent={locationUpload.percent} summary={locationUpload.summary} onClose={() => setLocationUpload(current => ({ ...current, open: false }))} />
    <BulkUploadProgressModal open={dropUpload.open} title="Dropdown master bulk upload" state={dropUpload.state} percent={dropUpload.percent} summary={dropUpload.summary} onClose={() => setDropUpload(current => ({ ...current, open: false }))} />
    <BulkUploadProgressModal open={componentUpload.open} title="Salary component bulk upload" state={componentUpload.state} percent={componentUpload.percent} summary={componentUpload.summary} onClose={() => setComponentUpload(current => ({ ...current, open: false }))} />
    <BulkUploadProgressModal open={salaryTemplateUpload.open} title="Salary template bulk upload" state={salaryTemplateUpload.state} percent={salaryTemplateUpload.percent} summary={salaryTemplateUpload.summary} onClose={() => setSalaryTemplateUpload(current => ({ ...current, open: false }))} />
    <BulkUploadProgressModal open={billingUpload.open} title="Client billing bulk upload" state={billingUpload.state} percent={billingUpload.percent} summary={billingUpload.summary} onClose={() => setBillingUpload(current => ({ ...current, open: false }))} />
    <BulkUploadPreviewModal preview={bulkPreview} importing={bulkPreviewImporting} onCancel={() => { setBulkPreview(emptyBulkUploadPreview); setBulkPreviewConfirm(null) }} onConfirm={preview => void confirmBulkPreview(preview)} />
    {renderComponentDrawer()}
  </form>
}

function InfoField(p: { label: string; help?: string; wide?: boolean; children: ReactNode }) {
  return <div className={`info-field ${p.wide ? 'wide' : ''}`}><span className="field-label">{p.label}{p.help && <HelpTip text={p.help} />}</span>{p.children}</div>
}

function HelpTip({ text }: { text: string }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const open = (target: HTMLElement) => { const box = target.getBoundingClientRect(); setPos({ top: box.bottom + 8, left: Math.min(Math.max(12, box.left + box.width / 2), window.innerWidth - 12) }) }
  return <>
    <span className="field-help" tabIndex={0} aria-label={text} onMouseEnter={event => open(event.currentTarget)} onMouseLeave={() => setPos(null)} onFocus={event => open(event.currentTarget)} onBlur={() => setPos(null)}>?</span>
    {pos && createPortal(<small className="field-help-popover" style={{ top: pos.top, left: pos.left }}>{text}</small>, document.body)}
  </>
}

function CitySelectWithAdd(p: { value: string; stateName: string; options: string[]; onChange: (value: string) => void; onAddCity: (city: string) => Promise<boolean> }) {
  const [city, setCity] = useState(''), [open, setOpen] = useState(false), [saving, setSaving] = useState(false)
  const addCity = async () => { setSaving(true); const ok = await p.onAddCity(city); setSaving(false); if (ok) { setCity(''); setOpen(false) } }
  return <>
    <AntSelect className="app-search-select" popupClassName="app-search-select-dropdown" showSearch value={p.value || ''} optionFilterProp="label" filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())} onChange={value => p.onChange(String(value))} options={[{ value: '', label: 'Select' }, ...unique([...p.options, p.value]).map(item => ({ value: item, label: item }))]} dropdownRender={menu => <>{menu}<Divider /><Button type="link" disabled={!p.stateName} onClick={() => setOpen(true)}>+ Add city</Button></>} />
    <Modal title="Add city" open={open} okText="Save city" confirmLoading={saving} okButtonProps={{ disabled: !city.trim() }} onOk={() => void addCity()} onCancel={() => { setOpen(false); setCity('') }}><Form component={false} layout="vertical"><Form.Item label="State"><Input value={p.stateName} disabled /></Form.Item><Form.Item label="City name" required><Input autoFocus value={city} onChange={event => setCity(event.target.value)} onPressEnter={() => void addCity()} placeholder="Enter city name" /></Form.Item></Form></Modal>
  </>
}

function WorkWeekMasterFields({ drop, setDrop }: { drop: Drop; setDrop: (drop: Drop) => void }) {
  const config = parseWorkWeekConfig(drop)
  const weeklyOffDays = weekDayOptions.filter(day => !config.workingDays.includes(day.value)).map(day => day.value)
  const update = (patch: Partial<WorkWeekConfig>) => {
    const next = normalizeWorkWeekConfig({ ...config, ...patch })
    setDrop({ ...drop, ...workWeekPayload(next) })
  }
  const toggleWeeklyOff = (day: number) => {
    const workingDays = config.workingDays.includes(day) ? config.workingDays.filter(item => item !== day) : [...config.workingDays, day]
    update({ workingDays, offSaturdays: day === 6 && !workingDays.includes(6) ? [] : config.offSaturdays })
  }
  const toggleSaturday = (occurrence: number) => {
    const offSaturdays = config.offSaturdays.includes(occurrence) ? config.offSaturdays.filter(item => item !== occurrence) : [...config.offSaturdays, occurrence]
    update({ offSaturdays })
  }

  return <>
    <Form.Item label="Pattern name" required><Input value={drop.value} readOnly /></Form.Item>
    <Form.Item label="Weekly off days" required>
      <Space wrap>{weekDayOptions.map(day => <AntCheckbox key={day.value} checked={weeklyOffDays.includes(day.value)} onChange={() => toggleWeeklyOff(day.value)}>{day.label}</AntCheckbox>)}</Space>
    </Form.Item>
    {config.workingDays.includes(6) && <Form.Item label="Extra Saturday off in every month">
      <Space wrap>{saturdayOptions.map(option => <AntCheckbox key={option.value} checked={config.offSaturdays.includes(option.value)} onChange={() => toggleSaturday(option.value)}>{option.label}</AntCheckbox>)}</Space>
    </Form.Item>}
    <Form.Item label="System config JSON" extra="Generated from the checkboxes above and saved in Dropdown Masters. Reports and attendance review use this config when available.">
      <Input.TextArea value={drop.configJson || JSON.stringify(config)} readOnly autoSize={{ minRows: 2, maxRows: 3 }} />
    </Form.Item>
  </>
}



function componentUsed(id: number, setup: Setup) {
  return setup.salaryStructures.some(structure => structure.lines.some(line => Number(line.componentId) === id))
}
