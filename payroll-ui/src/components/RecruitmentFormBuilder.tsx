import { clientChoice } from './ClientOption'
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import dayjs from 'dayjs'
import {
  AppstoreAddOutlined, ArrowDownOutlined, ArrowUpOutlined, CopyOutlined, DeleteOutlined, EditOutlined, FileAddOutlined, HolderOutlined, PlusOutlined,
} from '@ant-design/icons'
import { Alert, Button, Card, DatePicker, Drawer, Empty, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Tag, Tooltip, message as antMessage } from 'antd'
import { useAuthSession } from './AuthGate'
import { useToast } from './ToastProvider'
import { getClients } from '../services/payrollService'
import { getJsonResult } from '../services/apiClient'
import RecruitmentOfferClientSelect from './RecruitmentOfferClientSelect'
import {
  deleteRecruitmentFormDefinition, getRecruitmentForm, getRecruitmentForms, getRecruitmentOrchestrationLookups, publishRecruitmentFormVersion,
  saveRecruitmentFormDefinition, saveRecruitmentFormVersion, createSimilarRecruitmentForm,
} from '../services/recruitmentOrchestrationService'
import type { AttachmentFieldConfiguration, Client } from '../types/payroll'
import type {
  DynamicFormDefinition, DynamicFormField, DynamicFormFieldOption, DynamicFormFieldTypeCode, DynamicFormSection,
  DynamicFormValidationRule, DynamicFormValidationRuleType, DynamicFormVersion, RecruitmentOrchestrationLookups,
} from '../types/recruitmentOrchestration'
import { employeeCoreFields } from '../utils/employeeFields'
import { attachmentConfigurationLabel } from '../utils/attachmentConfigurationLabel'
import DataTable from './DataTable'
import RecruitmentEditorDrawer from './RecruitmentEditorDrawer'
import AttachmentConfigurationQuickAdd from './AttachmentConfigurationQuickAdd'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { isSelectedClientUser } from '../utils/clientAccess'
import './RecruitmentOrchestration.css'
import './RecruitmentFormBuilder.css'

type Props = { initialClientId?: number; clientScopeManaged?: boolean; employeeMode?: boolean; onSaved?: (form: DynamicFormDefinition) => void }
type SimilarFormDraft = { sourceClientId: number; source: DynamicFormDefinition | null; sourceVersionId: number; targetClientId: number; formName: string; formCode: string }
type SimilarFormResult = { definition: DynamicFormDefinition; version: DynamicFormVersion; warnings: string[] }

type BuilderDragPayload =
  | { kind: 'palette'; fieldTypeCode: DynamicFormFieldTypeCode }
  | { kind: 'field'; fieldId: number; sourceSectionId: number }
  | { kind: 'section'; sectionId: number }

const builderDragMime = 'application/x-frevopilot-form-builder'

const fieldTypes: Array<{ value: DynamicFormFieldTypeCode; label: string }> = [
  { value: 'TEXT', label: 'Single-line text' }, { value: 'TEXTAREA', label: 'Long text' },
  { value: 'NUMBER', label: 'Number' }, { value: 'DATE', label: 'Date' },
  { value: 'DATETIME', label: 'Date & time' }, { value: 'EMAIL', label: 'Email' },
  { value: 'PHONE', label: 'Phone' }, { value: 'SEARCH_SELECT', label: 'Searchable dropdown' },
  { value: 'MULTI_SELECT', label: 'Searchable multi-select' }, { value: 'RADIO', label: 'Radio group' },
  { value: 'CHECKBOX', label: 'Checkbox' }, { value: 'UPLOAD', label: 'Secure upload' },
]
const employeeInfoTypes = [
  { value: '0001', label: 'Organization' }, { value: '0002', label: 'Personal data' },
  { value: '0006', label: 'Addresses' }, { value: '0008', label: 'Basic pay' }, { value: '0009', label: 'Bank details' },
]
const semanticOptions = ['FIRST_NAME', 'LAST_NAME', 'FATHERS_NAME', 'EMAIL', 'PHONE', 'RESUME', 'CONSENT', 'CURRENT_LOCATION', 'CURRENT_COMPANY', 'CURRENT_DESIGNATION', 'TOTAL_EXPERIENCE_MONTHS', 'TOTAL_EXPERIENCE_YEARS', 'HIGHEST_QUALIFICATION', 'CERTIFICATIONS', 'CURRENT_CTC', 'EXPECTED_CTC', 'NOTICE_PERIOD_DAYS']
const emptyLookups: RecruitmentOrchestrationLookups = { lookupSources: [], attachmentConfigurations: [], attachmentFieldConfigurations: [], workflows: [], forms: [], positions: [], atsProfiles: [] }
const localId = () => -Math.floor(Date.now() + Math.random() * 100000)
const code = (value: string) => value.toUpperCase().trim().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
const fieldCodeForName = (label: string, fields: DynamicFormField[], id: number) => {
  const base = code(label).slice(0, 110) || `FIELD_${Math.abs(id)}`
  let next = base
  for (let suffix = 2; fields.some(field => field.id !== id && code(field.stableFieldCode) === next); suffix++) next = `${base}_${suffix}`
  return next
}
const isRecruitmentCandidateForm = (form: DynamicFormDefinition) => form.moduleCode.toUpperCase() === 'RECRUITMENT'
  && form.entityType.toUpperCase() === 'CANDIDATE' && !form.purposeCode.toUpperCase().startsWith('EMPLOYEE')
const isChoice = (type: DynamicFormFieldTypeCode) => ['SEARCH_SELECT', 'MULTI_SELECT', 'RADIO'].includes(type)
const isText = (type: DynamicFormFieldTypeCode) => ['TEXT', 'TEXTAREA', 'EMAIL', 'PHONE'].includes(type)
const isDate = (type: DynamicFormFieldTypeCode) => ['DATE', 'DATETIME'].includes(type)
const isScalar = (type: DynamicFormFieldTypeCode) => isText(type) || type === 'NUMBER' || isDate(type) || type === 'CHECKBOX'
const scalarTypesCompatible = (left: DynamicFormFieldTypeCode, right: DynamicFormFieldTypeCode) =>
  (isText(left) && isText(right)) || (left === 'NUMBER' && right === 'NUMBER') || (isDate(left) && isDate(right)) || (left === 'CHECKBOX' && right === 'CHECKBOX')

const validationRuleLabels: Record<DynamicFormValidationRuleType, string> = {
  REQUIRED: 'Required value',
  REGEX: 'Regular-expression pattern',
  EMAIL: 'Valid email address',
  PHONE: 'Valid phone number',
  DATE: 'Valid date',
  MIN_LENGTH: 'Minimum text length',
  MAX_LENGTH: 'Maximum text length',
  MIN_NUMBER: 'Minimum number',
  MAX_NUMBER: 'Maximum number',
  MIN_DATE: 'Earliest date',
  MAX_DATE: 'Latest date',
  BOOLEAN_TRUE: 'Must be checked',
  COMPARE_VALUE: 'Compare with a fixed value',
  COMPARE_FIELD: 'Compare with another field',
}

const validationRuleOptions = (fieldType: DynamicFormFieldTypeCode) => {
  const types: DynamicFormValidationRuleType[] = ['REQUIRED']
  if (isText(fieldType)) types.push('REGEX', 'EMAIL', 'PHONE', 'MIN_LENGTH', 'MAX_LENGTH')
  if (fieldType === 'NUMBER') types.push('MIN_NUMBER', 'MAX_NUMBER')
  if (isDate(fieldType)) types.push('DATE', 'MIN_DATE', 'MAX_DATE')
  if (fieldType === 'CHECKBOX') types.push('BOOLEAN_TRUE')
  if (isScalar(fieldType)) types.push('COMPARE_VALUE', 'COMPARE_FIELD')
  return types.map(value => ({ value, label: validationRuleLabels[value] }))
}

export default function RecruitmentFormBuilder({ initialClientId = 0, clientScopeManaged = false, employeeMode = false, onSaved }: Props) {
  const session = useAuthSession()
  const toast = useToast()
  const [modal, modalHolder] = Modal.useModal()
  const [message, messageHolder] = antMessage.useMessage()
  const [saveError, setSaveError] = useState('')
  const failSave = (error: string) => { setSaveError(error); toast(error, 'error'); return false }
  const apiBase = employeeMode ? '/api/employees/field-configuration' : '/api/recruitment-orchestration'
  const canDelete = !employeeMode && Boolean(session?.user.permissions.includes('settings.manage'))
  const scopeUser = session?.originalUser || session?.user
  const boundClientId = isSelectedClientUser(scopeUser) ? 0 : Number(scopeUser?.clientId || 0)
  const [clients, setClients] = useState<Client[]>([])
  const [clientId, setClientId] = useState(employeeMode ? initialClientId : boundClientId || initialClientId)
  const [employeeType, setEmployeeType] = useSessionPreference<string>(`employees.fields:${session?.user.id}:${clientId}:infotype`, '0002')
  const [forms, setForms] = useState<DynamicFormDefinition[]>([])
  const [editorOpen, setEditorOpen] = useState(false)
  const [lookups, setLookups] = useState(emptyLookups)
  const [definition, setDefinition] = useState<DynamicFormDefinition | null>(null)
  const [version, setVersion] = useState<DynamicFormVersion | null>(null)
  const [selectingFormId, setSelectingFormId] = useState<number | null>(null)
  const [selectedSectionId, setSelectedSectionId] = useState<number | null>(null)
  const [selectedFieldId, setSelectedFieldId] = useState<number | null>(null)
  const [fieldDrawer, setFieldDrawer] = useState(false)
  const [paletteSectionId, setPaletteSectionId] = useState<number | null>(null)
  const [sectionEditor, setSectionEditor] = useState<DynamicFormSection | null>(null)
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [dragging, setDragging] = useState<BuilderDragPayload | null>(null)
  const [dropSectionId, setDropSectionId] = useState<number | null>(null)
  const [similar, setSimilar] = useState<SimilarFormDraft | null>(null)
  const [similarSources, setSimilarSources] = useState<DynamicFormDefinition[]>([])
  const [copyLoading, setCopyLoading] = useState(false)
  const [copying, setCopying] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [copyWarnings, setCopyWarnings] = useState<string[]>([])
  const copyRequestRef = useRef(0)
  const copyAbortRef = useRef<AbortController | null>(null)
  const pendingCopyRef = useRef<SimilarFormResult | null>(null)
  const selectionRequestRef = useRef(0)
  const canvasScrollRef = useRef<HTMLDivElement | null>(null)
  const paletteScrollRef = useRef<HTMLDivElement | null>(null)
  const employeeBeforeEdit = useRef<DynamicFormVersion | null>(null)

  const load = async (scope: number, preferredId?: number) => {
    if (!scope) return
    const requestId = ++selectionRequestRef.current
    const [rows, options] = await Promise.all([getRecruitmentForms(scope, apiBase), getRecruitmentOrchestrationLookups(scope, apiBase)])
    if (requestId !== selectionRequestRef.current) return
    setForms(employeeMode ? rows : rows.filter(isRecruitmentCandidateForm)); setLookups(options)
    if (employeeMode) {
      const matches = rows.filter(row => row.purposeCode === `EMPLOYEE_INFOTYPE_${employeeType}`)
      const existing = matches.find(row => row.id === (preferredId ?? definition?.id)) ?? matches.find(row => row.status === 'Active') ?? matches[0]
      if (existing) await chooseForm(existing.id)
      else {
        const next = { ...blankDefinition(scope, clients.find(row => row.id === scope)?.name ?? ''), moduleCode: 'EMPLOYEE', entityType: 'EMPLOYEE',
          purposeCode: `EMPLOYEE_INFOTYPE_${employeeType}`, formCode: `EMPLOYEE_FIELDS_${employeeType}`, formName: `${employeeInfoTypes.find(row => row.value === employeeType)?.label || employeeType} fields`, requiresEmailVerification: false }
        const blank = blankVersion(0)
        setDefinition(next); setVersion(blank); setSelectedSectionId(blank.sections[0].id); setSelectedFieldId(null)
      }
    }
  }

  useEffect(() => {
    void (employeeMode ? getClients(true) : getClients(true, true)).then(rows => {
      setClients(rows)
      if (employeeMode && rows.length) setClientId(current => current || rows[0].id)
    })
  }, [])
  useEffect(() => {
    selectionRequestRef.current += 1
    setSelectingFormId(null)
    if (clientId) void load(clientId)
    setDefinition(null); setVersion(null); setSelectedSectionId(null); setSelectedFieldId(null); setFieldDrawer(false); setSectionEditor(null)
    setEditorOpen(false); setPaletteSectionId(null); setSaveError('')
    setCopyWarnings([])
    const pending = pendingCopyRef.current
    if (!employeeMode && pending?.definition.clientId === clientId) {
      pendingCopyRef.current = null
      installCopy(pending)
    }
  }, [clientId, employeeMode ? employeeType : ''])
  useEffect(() => () => { selectionRequestRef.current += 1 }, [])
  useEffect(() => () => { ++copyRequestRef.current; copyAbortRef.current?.abort() }, [])

  const cancelCopyReads = () => { ++copyRequestRef.current; copyAbortRef.current?.abort(); copyAbortRef.current = null }
  const selectSimilarSource = async (source: DynamicFormDefinition | undefined) => {
    cancelCopyReads(); setCopyError('')
    setSimilar(current => current ? { ...current, source: source ?? null, sourceVersionId: 0, formName: source ? `${source.formName.slice(0, 175)} copy` : '', formCode: source ? `${source.formCode.slice(0, 75)}_COPY` : '' } : current)
    if (!source) { setCopyLoading(false); return }
    const request = copyRequestRef.current
    const controller = new AbortController(); copyAbortRef.current = controller
    setCopyLoading(true)
    const response = await getJsonResult<DynamicFormDefinition | null>(`${apiBase}/forms/${source.id}`, null, { signal: controller.signal, toast: false, loader: false })
    if (request !== copyRequestRef.current || controller.signal.aborted) return
    setCopyLoading(false)
    if (!response.ok || !response.data) { setCopyError(response.error || 'The source form could not be loaded. Please try again.'); return }
    const versions = [...(response.data.versions || [])].sort((left, right) => right.versionNumber - left.versionNumber)
    const selected = versions.find(row => row.id === response.data!.currentPublishedVersionId) ?? versions.find(row => row.status !== 'Retired') ?? versions[0]
    if (!selected?.id) { setCopyError('This form has no saved version to copy. Choose another form.'); return }
    setSimilar(current => current?.source?.id === source.id ? { ...current, sourceVersionId: selected.id } : current)
  }
  const loadSimilarSources = async (sourceClientId: number, preselected?: DynamicFormDefinition) => {
    cancelCopyReads()
    const request = copyRequestRef.current
    const controller = new AbortController(); copyAbortRef.current = controller
    setCopyError(''); setSimilarSources([]); setCopyLoading(true)
    setSimilar(current => current ? { ...current, sourceClientId, source: null, sourceVersionId: 0, formName: '', formCode: '' } : current)
    const response = await getJsonResult<DynamicFormDefinition[]>(`${apiBase}/forms${sourceClientId ? `?clientId=${sourceClientId}` : ''}`, [], { signal: controller.signal, toast: false, loader: false })
    if (request !== copyRequestRef.current || controller.signal.aborted) return
    setCopyLoading(false)
    if (!response.ok) { setCopyError(response.error || 'Source forms could not be loaded. Please try again.'); return }
    const rows = response.data.filter(row => isRecruitmentCandidateForm(row)
      && (!sourceClientId || row.clientId === 0 || row.clientId === sourceClientId))
    setSimilarSources(rows)
    if (preselected) {
      const source = rows.find(row => row.id === preselected.id)
      if (source) await selectSimilarSource(source)
      else setCopyError('The source form is no longer available in your permitted clients.')
    }
  }
  const openSimilar = (source?: DynamicFormDefinition) => {
    cancelCopyReads()
    const sourceClientId = source?.clientId || boundClientId || 0
    setCopyError('')
    setSimilar({ sourceClientId, source: null, sourceVersionId: 0, targetClientId: clientId || source?.clientId || boundClientId, formName: '', formCode: '' })
    void loadSimilarSources(sourceClientId, source)
  }
  const closeSimilar = () => {
    if (copying) return
    cancelCopyReads(); setSimilar(null); setSimilarSources([]); setCopyLoading(false); setCopyError('')
  }
  const installCopy = (copy: SimilarFormResult) => {
    setEditorOpen(true); setSaveError('')
    setDefinition(copy.definition); setVersion(copy.version)
    setSelectedSectionId(copy.version.sections[0]?.id ?? null); setSelectedFieldId(null)
    setFieldDrawer(false); setSectionEditor(null); setCopyWarnings(copy.warnings || [])
  }
  const createSimilar = async () => {
    if (!similar?.source || !similar.sourceVersionId || !similar.targetClientId || !similar.formName.trim() || !code(similar.formCode) || copyLoading || copying) return
    setCopying(true); setCopyError('')
    try {
      const response = await createSimilarRecruitmentForm(similar.source.id, { sourceVersionId: similar.sourceVersionId, targetClientId: similar.targetClientId, formName: similar.formName.trim(), formCode: code(similar.formCode) })
      if (!response.ok || !response.data) { setCopyError(response.error || 'The form could not be copied. Please try again.'); return }
      const copy = response.data
      cancelCopyReads(); setSimilar(null); setSimilarSources([]); setCopyLoading(false)
      if (copy.definition.clientId !== clientId) { pendingCopyRef.current = copy; setClientId(copy.definition.clientId) }
      else { installCopy(copy); setForms(current => [...current.filter(row => row.id !== copy.definition.id), copy.definition]) }
      onSaved?.(copy.definition)
    } catch { setCopyError('The form could not be copied. Please try again.') }
    finally { setCopying(false) }
  }

  const selectedSection = version?.sections.find(row => row.id === selectedSectionId) ?? null
  const paletteSection = version?.sections.find(row => row.id === paletteSectionId) ?? null
  const selectedField = selectedSection?.fields.find(row => row.id === selectedFieldId)
    ?? version?.sections.flatMap(row => row.fields).find(row => row.id === selectedFieldId)
    ?? null
  const readOnly = version?.status === 'Published' || version?.status === 'Retired'

  const chooseForm = async (id: number) => {
    if (!employeeMode) setEditorOpen(true)
    setSaveError('')
    const requestId = ++selectionRequestRef.current
    setSelectingFormId(id)
    setDefinition(null); setVersion(null); setSelectedSectionId(null); setSelectedFieldId(null); setFieldDrawer(false); setSectionEditor(null)
    setCopyWarnings([])
    try {
      const row = await getRecruitmentForm(id, apiBase)
      if (requestId !== selectionRequestRef.current) return
      if (!row) {
        message.error('Unable to load the selected form.')
        return
      }
      const ordered = [...(row.versions || [])].sort((a, b) => b.versionNumber - a.versionNumber)
      const selected = (employeeMode ? ordered.find(item => item.id === row.currentPublishedVersionId) : ordered.find(item => item.status === 'Draft'))
        ?? ordered.find(item => item.status === 'Draft')
        ?? ordered.find(item => item.id === row.currentPublishedVersionId)
        ?? ordered[0]
        ?? blankVersion(row.id)
      const normalized = normalizeVersionValidationRules(employeeMode ? cloneVersion(selected, row.id) : selected)
      setDefinition(row); setVersion(normalized)
      setSelectedSectionId(normalized.sections[0]?.id ?? null); setSelectedFieldId(null)
    } catch {
      if (requestId === selectionRequestRef.current) message.error('Unable to load the selected form.')
    } finally {
      if (requestId === selectionRequestRef.current) setSelectingFormId(null)
    }
  }

  const startNew = () => {
    if (!clientId) return message.warning('Select a client first.')
    setSaveError('')
    selectionRequestRef.current += 1
    setSelectingFormId(null)
    setCopyWarnings([])
    const next = blankDefinition(clientId, clients.find(row => row.id === clientId)?.name ?? '')
    next.formName = `${(next.clientName.trim() || 'Candidate').slice(0, 175)} Form`
    const baseCode = code(next.formName).slice(0, 110) || 'CANDIDATE_FORM'
    next.formCode = baseCode
    for (let suffix = 2; forms.some(row => code(row.formCode) === next.formCode); suffix++) next.formCode = `${baseCode}_${suffix}`
    const resumeConfiguration = lookups.attachmentConfigurations
      .filter(row => row.isActive && code(row.attributeCode) === 'RESUME' && (row.clientId === 0 || row.clientId === clientId))
      .sort((left, right) => Number(right.clientId === clientId) - Number(left.clientId === clientId))[0]
    const draft = standardCandidateVersion(0, resumeConfiguration?.id ?? null)
    if (employeeMode) { next.moduleCode = 'EMPLOYEE'; next.entityType = 'EMPLOYEE'; next.purposeCode = 'EMPLOYEE_INFOTYPE_0002'; next.requiresEmailVerification = false; draft.sections[0].fields = [] }
    setDefinition(next); setVersion(draft); setSelectedSectionId(draft.sections[0].id); setSelectedFieldId(null)
    setFieldDrawer(false); setPaletteSectionId(null); setSectionEditor(null); setEditorOpen(true)
    if (!employeeMode) toast(`${next.formName} opened. Edit the name and fields, then publish.`, 'info')
  }

  const beginRevision = () => {
    if (!definition || !version) return
    const copy = cloneVersion(version, definition.id)
    setVersion(copy); setSelectedSectionId(copy.sections[0]?.id ?? null); setSelectedFieldId(null)
  }

  const cancelRevision = async () => {
    if (!definition?.id || version?.id !== 0 || !definition.currentPublishedVersionId) return
    const definitionId = definition.id
    const publishedVersionId = definition.currentPublishedVersionId
    setSelectingFormId(definitionId)
    try {
      const row = await getRecruitmentForm(definitionId, apiBase)
      const published = row?.versions.find(item => item.id === publishedVersionId)
      if (!row || !published) return message.error('Published version could not be restored.')
      const normalized = normalizeVersionValidationRules(published)
      setDefinition(row)
      setVersion(normalized)
      setSelectedSectionId(normalized.sections[0]?.id ?? null)
      setSelectedFieldId(null)
      setFieldDrawer(false)
      message.success('Revision cancelled. Published version restored.')
    } finally {
      setSelectingFormId(null)
    }
  }

  const patchDefinition = (patch: Partial<DynamicFormDefinition>) => setDefinition(current => current ? { ...current, ...patch } : current)
  const chooseModule = (moduleCode: string) => patchDefinition(moduleCode === 'EMPLOYEE'
    ? { moduleCode, purposeCode: 'EMPLOYEE_INFOTYPE_0002', entityType: 'EMPLOYEE' }
    : { moduleCode: 'RECRUITMENT', purposeCode: 'CANDIDATE_APPLICATION', entityType: 'CANDIDATE' })
  const employeeInfotype = definition?.purposeCode.match(/EMPLOYEE_INFOTYPE_(.+)$/)?.[1] || '0002'
  const patchVersion = (patch: Partial<DynamicFormVersion>) => setVersion(current => current ? { ...current, ...patch } : current)
  const registerAttachment = (row: AttachmentFieldConfiguration) => setLookups(current => ({ ...current,
    attachmentConfigurations: [...current.attachmentConfigurations.filter(item => item.id !== row.id), row],
    attachmentFieldConfigurations: [...current.attachmentFieldConfigurations.filter(item => item.id !== row.id), row],
  }))
  const patchSection = (sectionId: number, patch: Partial<DynamicFormSection>) => patchVersion({
    sections: version!.sections.map(row => row.id === sectionId ? { ...row, ...patch } : row),
  })
  const patchField = (fieldId: number, patch: Partial<DynamicFormField>) => setVersion(current => current ? { ...current,
    sections: current.sections.map(section => ({
      ...section, fields: section.fields.map(field => field.id === fieldId ? { ...field, ...patch } : field),
    })),
  } : current)
  const renameField = (fieldId: number, label: string) => setVersion(current => current ? { ...current,
    sections: current.sections.map(section => ({ ...section, fields: section.fields.map(field => field.id === fieldId
      ? { ...field, label, stableFieldCode: fieldCodeForName(label, current.sections.flatMap(row => row.fields), fieldId) } : field) })),
  } : current)

  const addSection = () => {
    if (!version || readOnly) return
    const id = localId()
    const next: DynamicFormSection = {
      id, formVersionId: version.id, sectionCode: `SECTION_${Math.abs(id)}`,
      sectionLabel: `Section ${version.sections.length + 1}`, description: '', displayOrder: version.sections.length + 1, fields: [],
    }
    patchVersion({ sections: [...version.sections, next] }); setSelectedSectionId(id); setSectionEditor(next)
  }

  const saveSectionEditor = () => {
    if (!sectionEditor || !sectionEditor.sectionLabel.trim()) return message.warning('Section label is required.')
    patchSection(sectionEditor.id, { ...sectionEditor, sectionCode: code(sectionEditor.sectionCode || sectionEditor.sectionLabel) })
    setSectionEditor(null)
  }

  const removeSection = (sectionId: number) => modal.confirm({
    title: 'Delete this section?', content: 'All draft fields inside this section will also be removed.', okText: 'Delete', okButtonProps: { danger: true },
    onOk: () => {
      const sections = version!.sections.filter(row => row.id !== sectionId).map((row, index) => ({ ...row, displayOrder: index + 1 }))
      patchVersion({ sections }); setSelectedSectionId(sections[0]?.id ?? null); setSelectedFieldId(null)
    },
  })

  const moveSection = (sectionId: number, delta: number) => {
    const rows = [...version!.sections]; const index = rows.findIndex(row => row.id === sectionId); const target = index + delta
    if (index < 0 || target < 0 || target >= rows.length) return
    ;[rows[index], rows[target]] = [rows[target], rows[index]]
    patchVersion({ sections: rows.map((row, rowIndex) => ({ ...row, displayOrder: rowIndex + 1 })) })
  }

  const addField = (fieldTypeCode: DynamicFormFieldTypeCode, targetSectionId = selectedSection?.id, targetIndex?: number, openProperties = employeeMode) => {
    if (!targetSectionId || readOnly) return message.info('Select an editable section first.')
    const targetSection = version?.sections.find(row => row.id === targetSectionId)
    if (!targetSection) return message.info('Select an editable section first.')
    const id = localId(); const label = fieldTypes.find(row => row.value === fieldTypeCode)?.label ?? fieldTypeCode
    const field: DynamicFormField = {
      id, formVersionId: version!.id, sectionId: targetSection.id, fieldTypeCode,
      stableFieldCode: `FIELD_${Math.abs(id)}`, label, placeholder: '', helpText: '', isRequired: false,
      displayOrder: targetSection.fields.length + 1, widthColumns: 6, minimumLength: null, maximumLength: null,
      minimumNumber: null, maximumNumber: null, minimumDate: null, maximumDate: null,
      attachmentFieldConfigurationId: null, lookupSourceCode: '', isActive: true, options: [], semanticCodes: [], validationRules: [],
    }
    setVersion(current => {
      const target = current?.sections.find(section => section.id === targetSectionId)
      if (!current || !target) return current
      const fields = [...target.fields]
      const next = { ...field, formVersionId: current.id, stableFieldCode: fieldCodeForName(label, current.sections.flatMap(section => section.fields), id) }
      fields.splice(targetIndex == null ? fields.length : Math.max(0, Math.min(targetIndex, fields.length)), 0, next)
      return { ...current, sections: current.sections.map(section => section.id === targetSectionId
        ? { ...section, fields: fields.map((row, index) => ({ ...row, sectionId: targetSectionId, displayOrder: index + 1 })) } : section) }
    })
    setSelectedSectionId(targetSection.id); setSelectedFieldId(id); setFieldDrawer(openProperties)
  }

  const addStandardResumeField = () => {
    if (!selectedSection || readOnly) return message.info('Select an editable section first.')

    const existingResume = version!.sections
      .flatMap(section => section.fields.map(field => ({ section, field })))
      .find(({ field }) => field.semanticCodes.some(semantic => code(semantic) === 'RESUME') || code(field.stableFieldCode) === 'RESUME')
    if (existingResume) {
      setSelectedSectionId(existingResume.section.id)
      setSelectedFieldId(existingResume.field.id)
      setFieldDrawer(true)
      return message.info('This form already has a Resume / CV field. Review the existing field instead of adding another.')
    }

    const resumeConfiguration = lookups.attachmentConfigurations
      .filter(row => row.isActive && code(row.attributeCode) === 'RESUME' && (row.clientId === 0 || row.clientId === clientId))
      .sort((left, right) => Number(right.clientId === clientId) - Number(left.clientId === clientId))[0]
    if (!resumeConfiguration) {
      return message.warning('No active Resume attachment field is configured for this client. Add one in Settings > Attachments, then retry.')
    }

    const id = localId()
    const field: DynamicFormField = {
      id,
      formVersionId: version!.id,
      sectionId: selectedSection.id,
      fieldTypeCode: 'UPLOAD',
      stableFieldCode: 'RESUME',
      label: 'Resume / CV',
      placeholder: '',
      helpText: 'Upload PDF, DOC, DOCX, ODT, RTF or TXT. The file is stored privately and used for ATS matching.',
      isRequired: true,
      displayOrder: selectedSection.fields.length + 1,
      widthColumns: 12,
      minimumLength: null,
      maximumLength: null,
      minimumNumber: null,
      maximumNumber: null,
      minimumDate: null,
      maximumDate: null,
      attachmentFieldConfigurationId: resumeConfiguration.id,
      lookupSourceCode: '',
      isActive: true,
      options: [],
      semanticCodes: ['RESUME'],
      validationRules: [],
    }
    patchSection(selectedSection.id, { fields: [...selectedSection.fields, field] })
    setSelectedFieldId(id)
    setFieldDrawer(true)
    message.success('Standard Resume / CV field added. It is required and connected to the secure Resume attachment configuration.')
  }

  const removeField = (fieldId: number) => {
    if (!version || readOnly) return
    const owner = version.sections.find(section => section.fields.some(field => field.id === fieldId))
    if (!owner) return
    patchSection(owner.id, { fields: owner.fields.filter(row => row.id !== fieldId).map((row, index) => ({ ...row, displayOrder: index + 1 })) })
    setSelectedFieldId(null); setFieldDrawer(false)
  }

  const confirmRemoveField = (field: DynamicFormField) => modal.confirm({
    zIndex: 1400,
    title: `Remove ${field.label}?`,
    content: 'This removes the field from the current draft form.',
    okText: 'Remove field',
    okButtonProps: { danger: true },
    onOk: () => removeField(field.id),
  })

  const moveField = (fieldId: number, delta: number) => {
    if (!selectedSection || readOnly) return
    const rows = [...selectedSection.fields]; const index = rows.findIndex(row => row.id === fieldId); const target = index + delta
    if (index < 0 || target < 0 || target >= rows.length) return
    ;[rows[index], rows[target]] = [rows[target], rows[index]]
    patchSection(selectedSection.id, { fields: rows.map((row, rowIndex) => ({ ...row, displayOrder: rowIndex + 1 })) })
  }

  const moveSectionTo = (sectionId: number, targetIndex: number) => {
    if (!version || readOnly) return
    const rows = [...version.sections]
    const sourceIndex = rows.findIndex(row => row.id === sectionId)
    if (sourceIndex < 0) return
    const [section] = rows.splice(sourceIndex, 1)
    rows.splice(Math.max(0, Math.min(targetIndex, rows.length)), 0, section)
    patchVersion({ sections: rows.map((row, index) => ({ ...row, displayOrder: index + 1 })) })
    setSelectedSectionId(sectionId)
  }

  const moveFieldTo = (fieldId: number, sourceSectionId: number, targetSectionId: number, targetIndex?: number) => {
    if (!version || readOnly) return
    const sections = version.sections.map(section => ({ ...section, fields: [...section.fields] }))
    const source = sections.find(section => section.id === sourceSectionId)
    const target = sections.find(section => section.id === targetSectionId)
    const sourceIndex = source?.fields.findIndex(field => field.id === fieldId) ?? -1
    if (!source || !target || sourceIndex < 0) return
    const [field] = source.fields.splice(sourceIndex, 1)
    let insertAt = targetIndex == null ? target.fields.length : targetIndex
    if (sourceSectionId === targetSectionId && sourceIndex < insertAt) insertAt -= 1
    target.fields.splice(Math.max(0, Math.min(insertAt, target.fields.length)), 0, { ...field, sectionId: targetSectionId })
    patchVersion({
      sections: sections.map(section => ({
        ...section,
        fields: section.fields.map((row, index) => ({ ...row, sectionId: section.id, displayOrder: index + 1 })),
      })),
    })
    setSelectedSectionId(targetSectionId)
    setSelectedFieldId(fieldId)
  }

  const startDrag = (event: ReactDragEvent, payload: BuilderDragPayload) => {
    if (readOnly) return
    event.dataTransfer.effectAllowed = payload.kind === 'palette' ? 'copy' : 'move'
    event.dataTransfer.setData(builderDragMime, JSON.stringify(payload))
    setDragging(payload)
  }

  const dragPayload = (event: ReactDragEvent): BuilderDragPayload | null => {
    const raw = event.dataTransfer.getData(builderDragMime)
    if (!raw) return dragging
    try { return JSON.parse(raw) as BuilderDragPayload } catch { return dragging }
  }

  const finishDrag = () => {
    setDragging(null)
    setDropSectionId(null)
  }

  const autoScrollCanvas = (event: ReactDragEvent) => {
    const canvas = canvasScrollRef.current
    if (!canvas || !dragging) return
    const bounds = canvas.getBoundingClientRect()
    const edgeSize = Math.min(96, Math.max(56, bounds.height * .14))
    if (event.clientY < bounds.top + edgeSize) canvas.scrollBy({ top: -22 })
    else if (event.clientY > bounds.bottom - edgeSize) canvas.scrollBy({ top: 22 })
  }

  const dropOnSection = (event: ReactDragEvent, targetSectionId: number, targetSectionIndex: number) => {
    event.preventDefault()
    event.stopPropagation()
    const payload = dragPayload(event)
    if (payload?.kind === 'palette') addField(payload.fieldTypeCode, targetSectionId, undefined, false)
    if (payload?.kind === 'field') moveFieldTo(payload.fieldId, payload.sourceSectionId, targetSectionId)
    if (payload?.kind === 'section') moveSectionTo(payload.sectionId, targetSectionIndex)
    finishDrag()
  }

  const dropOnField = (event: ReactDragEvent, targetSectionId: number, targetSectionIndex: number, targetFieldIndex: number) => {
    event.preventDefault()
    event.stopPropagation()
    const payload = dragPayload(event)
    if (payload?.kind === 'palette') addField(payload.fieldTypeCode, targetSectionId, targetFieldIndex, false)
    if (payload?.kind === 'field') moveFieldTo(payload.fieldId, payload.sourceSectionId, targetSectionId, targetFieldIndex)
    if (payload?.kind === 'section') moveSectionTo(payload.sectionId, targetSectionIndex)
    finishDrag()
  }

  const save = async (nextVersion = version, showSuccess = true) => {
    if (!definition || !nextVersion || readOnly || saving) return false
    setSaveError('')
    const preparedVersion = withStableValidationReferences(!employeeMode && code(definition.purposeCode) === 'CANDIDATE_APPLICATION' ? withCandidateMappings(nextVersion) : nextVersion)
    const error = validate(definition, preparedVersion); if (error) return failSave(error)
    if (employeeMode) {
      const names = preparedVersion.sections.flatMap(section => section.fields).filter(field => field.isActive).map(field => field.label.trim().toLowerCase())
      if (new Set(names).size !== names.length) { toast('A field with this name already exists.', 'warning'); return false }
    }
    setSaving(true)
    try {
      const definitionResponse = await saveRecruitmentFormDefinition({
        id: definition.id, clientId: definition.clientId, moduleCode: code(definition.moduleCode), formCode: code(definition.formCode || definition.formName),
        formName: definition.formName.trim(), purposeCode: code(definition.purposeCode), entityType: code(definition.entityType), status: definition.status,
        requiresEmailVerification: definition.requiresEmailVerification,
      }, apiBase, { toast: false })
      if (!definitionResponse.ok || !definitionResponse.data) return failSave(definitionResponse.error || 'The form could not be saved. Review its name and code.')
      setDefinition(definitionResponse.data)
      const versionResponse = await saveRecruitmentFormVersion(definitionResponse.data.id, { ...preparedVersion, formDefinitionId: definitionResponse.data.id }, apiBase, employeeMode ? undefined : definition.clientId, { toast: false })
      if (!versionResponse.ok || !versionResponse.data) return failSave(versionResponse.error || 'The form draft could not be saved. Your fields are retained; correct the reported details and retry.')
      setVersion(versionResponse.data)
      setSelectedSectionId(versionResponse.data.sections[0]?.id ?? null); setSelectedFieldId(null); setFieldDrawer(false); setPaletteSectionId(null); setSectionEditor(null)
      if (employeeMode) {
        const published = await publishRecruitmentFormVersion(versionResponse.data.id, apiBase, definitionResponse.data.id, undefined, { toast: false })
        if (!published.ok) return failSave(published.error || 'Employee fields could not be published.')
        setFieldDrawer(false); employeeBeforeEdit.current = null
        toast('Employee fields saved.', 'success')
      }
      if (employeeMode) { onSaved?.(definitionResponse.data); await load(definition.clientId, definitionResponse.data.id) }
      else {
        const saved = { ...definitionResponse.data, versions: [versionResponse.data, ...(definitionResponse.data.versions || []).filter(row => row.id !== versionResponse.data!.id)] }
        setDefinition(saved); setForms(current => [saved, ...current.filter(row => row.id !== saved.id)].filter(isRecruitmentCandidateForm))
        onSaved?.(saved)
        if (showSuccess) toast(`${saved.formName} draft saved.`, 'success')
        return { definition: saved, version: versionResponse.data }
      }
      return true
    } catch (error) { return failSave(error instanceof Error ? error.message : 'Unable to save. Please try again.') }
    finally { setSaving(false) }
  }

  const publish = async () => {
    const saved = await save(version, false)
    if (saved && saved !== true) await publishSaved(saved.definition, saved.version)
  }

  const publishSaved = async (form: DynamicFormDefinition, draft: DynamicFormVersion) => {
    if (publishing) return
    setPublishing(true); setSaveError('')
    try {
      const response = await publishRecruitmentFormVersion(draft.id, apiBase, form.id, form.clientId, { toast: false })
      if (!response.ok || !response.data) { failSave(response.error || 'The form could not be published.'); return }
      const published = { ...form, currentPublishedVersionId: response.data.id,
        versions: [response.data, ...form.versions.filter(row => row.id !== response.data!.id).map(row => row.status === 'Published' ? { ...row, status: 'Retired' as const } : row)] }
      setDefinition(published); setVersion(response.data)
      setForms(current => [published, ...current.filter(row => row.id !== published.id)].filter(isRecruitmentCandidateForm))
      setFieldDrawer(false); setPaletteSectionId(null); setSectionEditor(null); setEditorOpen(false)
      toast(`${published.formName} published successfully.`, 'success'); onSaved?.(published)
    } catch (error) { failSave(error instanceof Error ? error.message : 'The form could not be published.') }
    finally { setPublishing(false) }
  }

  const removeDefinition = async (row: DynamicFormDefinition) => {
    if (selectingFormId === row.id) {
      selectionRequestRef.current += 1
      setSelectingFormId(null)
    }
    const response = await deleteRecruitmentFormDefinition(row.id, row.clientId)
    if (!response.ok) return
    if (definition?.id === row.id) {
      setEditorOpen(false)
      setDefinition(null); setVersion(null); setSelectedSectionId(null); setSelectedFieldId(null)
    }
    await load(row.clientId)
  }

  const clientOptions = clients.map(clientChoice)
  const closeEditor = () => { if (!saving && !publishing) { setEditorOpen(false); setFieldDrawer(false); setPaletteSectionId(null); setSectionEditor(null) } }
  const isUnsavedRevision = Boolean(definition?.id && definition.currentPublishedVersionId && version?.id === 0)
  if (employeeMode) {
    const fields = version?.sections.flatMap(section => section.fields).filter(field => field.isActive) ?? []
    const cancelEdit = () => { if (employeeBeforeEdit.current) setVersion(employeeBeforeEdit.current); employeeBeforeEdit.current = null; setFieldDrawer(false) }
    const groups = forms.filter(row => row.purposeCode === `EMPLOYEE_INFOTYPE_${employeeType}`)
    const locked = !!selectedField && definition?.versions.some(version => ['Published', 'Retired'].includes(version.status) && version.sections.some(section => section.fields.some(field => field.stableFieldCode === selectedField.stableFieldCode)))
    return <section className="employee-fields-crud">
      {modalHolder}{messageHolder}
      <Space wrap className="employee-fields-toolbar">
        <Select aria-label="Info type" disabled={saving || fieldDrawer} value={employeeType} options={employeeInfoTypes} onChange={setEmployeeType} />
        {groups.length > 1 && <Select aria-label="Field group" disabled={saving || fieldDrawer} value={definition?.id} options={groups.map(row => ({ value: row.id, label: row.formName }))} onChange={id => void chooseForm(id)} />}
        <Button type="primary" icon={<PlusOutlined />} disabled={!version || saving || selectingFormId !== null} onClick={() => { employeeBeforeEdit.current = version; addField('TEXT', version?.sections[0]?.id) }}>Add field</Button>
      </Space>
      <details className="employee-core-fields"><summary>Existing fields</summary>{employeeCoreFields[employeeType]?.join(', ')}</details>
      <DataTable rows={fields} loading={!version || selectingFormId !== null} fillHeight exportFileName="employee-field-configuration" emptyText="No additional fields. Use Add field to create one."
        columns={[{ key: 'label', label: 'Field name' }, { key: 'fieldTypeCode', label: 'Type', value: row => fieldTypes.find(type => type.value === row.fieldTypeCode)?.label || row.fieldTypeCode }, { key: 'isRequired', label: 'Required', value: row => row.isRequired ? 'Yes' : 'No' }]}
        actions={field => <Space><Button size="small" disabled={saving} onClick={() => { employeeBeforeEdit.current = version; setSelectedSectionId(field.sectionId); setSelectedFieldId(field.id); setFieldDrawer(true) }}>Edit</Button>
          <Popconfirm title={`Delete ${field.label}?`} description="Removes this field from forms and templates; saved employee history is retained." okText="Delete" onConfirm={async () => { await save({ ...version!, sections: version!.sections.map(section => ({ ...section, fields: section.fields.map(row => row.id === field.id ? { ...row, isActive: false } : row) })) }) }}><Button size="small" danger disabled={saving}>Delete</Button></Popconfirm></Space>} />
      <Drawer rootClassName="recruitment-form-field-drawer" width="min(720px, 96vw)" title={employeeBeforeEdit.current?.sections.some(section => section.fields.some(field => field.id === selectedFieldId)) ? 'Edit field' : 'Add field'} open={fieldDrawer && !!selectedField} onClose={() => !saving && cancelEdit()} closable={!saving}
        footer={<Space><Button disabled={saving} onClick={cancelEdit}>Cancel</Button><Button type="primary" loading={saving} onClick={() => void save()}>Save</Button></Space>}>
        {selectedField && <FieldProperties simple stableCodeLocked={locked} field={selectedField} allFields={version?.sections.flatMap(section => section.fields) ?? []} lookups={lookups} clientId={clientId} moduleCode={definition?.moduleCode} formCode={definition?.purposeCode} onAttachmentCreated={registerAttachment} readOnly={saving} patch={value => patchField(selectedField.id, value)} />}
      </Drawer>
    </section>
  }
  return <section className="orchestration-shell recruitment-form-builder candidate-form-list">
    {modalHolder}{messageHolder}
    <div className="orchestration-toolbar form-builder-page-toolbar">
      <Space wrap className="form-builder-top-actions">{!clientScopeManaged && <><span className="recruitment-command-label">Client</span><RecruitmentOfferClientSelect includeSetup aria-label="Candidate form client" data-testid="form-builder-client" disabled={!!boundClientId} value={clientId || undefined} placeholder="Select client" options={clientOptions} onChange={value => setClientId(value || 0)} /></>}<Button data-testid="form-builder-new" icon={<PlusOutlined />} type="primary" onClick={startNew}>New form</Button><Button data-testid="form-builder-create-similar" icon={<CopyOutlined />} onClick={() => openSimilar()}>Create similar</Button></Space>
    </div>
    <div className="candidate-form-table"><DataTable<DynamicFormDefinition> fillHeight rows={forms} getRowId={row => row.id} title="Candidate forms" exportFileName="candidate-forms" emptyText="No candidate forms yet. Click New form to create one." columns={[
      { key: 'formName', label: 'Form name', wrap: true }, { key: 'formCode', label: 'Code' }, { key: 'purposeCode', label: 'Purpose' },
      { key: 'publication', label: 'Status', value: row => row.currentPublishedVersionId ? 'Published' : 'Draft', render: row => <Tag color={row.currentPublishedVersionId ? 'green' : 'orange'}>{row.currentPublishedVersionId ? 'Published' : 'Draft'}</Tag> },
      { key: 'status', label: 'Active', value: row => row.status === 'Active' ? 'Yes' : 'No' },
    ]} actionsWidth={270} actions={row => <Space size={6}>
      <Button size="small" icon={<EditOutlined />} loading={selectingFormId === row.id} onClick={() => void chooseForm(row.id)}>{row.currentPublishedVersionId ? 'Open' : 'Edit'}</Button>
      <Button size="small" icon={<CopyOutlined />} onClick={() => openSimilar(row)}>Create similar</Button>
      {canDelete && <Popconfirm title="Delete this form?" description="Only forms without postings, pipeline stages or submissions can be deleted." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => void removeDefinition(row)}><Button aria-label={`Delete ${row.formName}`} size="small" danger icon={<DeleteOutlined />} /></Popconfirm>}
    </Space>} /></div>
    <RecruitmentEditorDrawer open={editorOpen} className="candidate-form-editor" width="min(1480px, 98vw)" title={definition?.id ? 'Candidate form' : 'New candidate form'} eyebrow="Form canvas" description={definition?.formName} onClose={closeEditor}
      footer={<Space wrap style={{ width: '100%', justifyContent: 'flex-end' }}>
        <Button disabled={saving || publishing} onClick={closeEditor}>Close</Button>
        {definition && version && (readOnly ? <Button type="primary" icon={<EditOutlined />} onClick={beginRevision}>Create next version</Button> : <>
          {isUnsavedRevision && <Button danger disabled={saving || publishing} onClick={cancelRevision}>Cancel revision</Button>}
          <Button data-testid="form-builder-save" loading={saving} disabled={publishing} onClick={() => void save()}>Save draft</Button>
          <Button data-testid="form-builder-publish" type="primary" loading={publishing} disabled={saving} onClick={() => void publish()}>Publish</Button>
        </>)}
      </Space>}>
    <div className="recruitment-form-builder candidate-form-editor-content">
    {saveError && <Alert type="error" showIcon message={saveError} closable onClose={() => setSaveError('')} />}
    <div className="form-builder-layout">
      <aside className="form-builder-side-rail" aria-label="Form designer tools">
        {definition && version && <Card size="small" className="form-builder-palette-card" title={<Space size={7}><AppstoreAddOutlined /><span>Field palette</span></Space>} extra={<Tooltip title="Add a new section"><Button aria-label="Add section" size="small" icon={<PlusOutlined />} disabled={readOnly} onClick={addSection}>Section</Button></Tooltip>}>
          {!readOnly && <p className="form-builder-palette-help">Choose a section, then click a field. You can also drag it to an exact position.</p>}
          <Select
            className="form-builder-section-picker"
            aria-label="Section receiving new fields"
            disabled={readOnly || !version.sections.length}
            value={selectedSectionId ?? undefined}
            placeholder="Add fields to section"
            onChange={value => { setSelectedSectionId(value); setSelectedFieldId(null) }}
            options={version.sections.map(section => ({ value: section.id, label: section.sectionLabel }))}
          />
          {definition.moduleCode === 'RECRUITMENT' && <Button block data-testid="form-builder-add-standard-resume" type="dashed" disabled={readOnly || !selectedSection} onClick={addStandardResumeField} icon={<FileAddOutlined />}>Standard Resume / CV</Button>}
          <div ref={paletteScrollRef} className="field-palette">{fieldTypes.map(item => <Button data-testid={`form-builder-add-${item.value.toLowerCase()}`} disabled={readOnly || !selectedSection} draggable={!readOnly && Boolean(version.sections.length)} key={item.value} onClick={() => addField(item.value)} onDragStart={event => startDrag(event, { kind: 'palette', fieldTypeCode: item.value })} onDragEnd={finishDrag} icon={item.value === 'UPLOAD' ? <FileAddOutlined /> : <HolderOutlined />}>{item.label}</Button>)}</div>
        </Card>}
      </aside>
      {selectingFormId !== null ? <Card data-testid="form-builder-selection-loading" className="form-builder-start-card" loading aria-busy="true" aria-label="Loading selected form" /> : !definition || !version ? <Card className="form-builder-start-card"><Empty description="Close this drawer and open a form from the table." /></Card> : <div ref={canvasScrollRef} className="form-builder-canvas" onDragOver={autoScrollCanvas}>
        {copyWarnings.length > 0 && <Alert type="warning" showIcon message="Review copied form settings" description={<ul>{copyWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>} />}
        <Card size="small" className="form-builder-settings-card"><div className="orchestration-toolbar form-builder-version-toolbar"><Space wrap><Tag color={version.status === 'Published' ? 'green' : version.status === 'Retired' ? 'default' : 'gold'}>v{version.versionNumber} · {version.status}</Tag><Switch disabled={readOnly} checked={definition.status === 'Active'} onChange={active => patchDefinition({ status: active ? 'Active' : 'Inactive' })} checkedChildren="Active" unCheckedChildren="Inactive" /></Space></div>
          <div className="form-builder-meta"><Form.Item label="Form name" required><Input data-testid="form-builder-name" disabled={readOnly} value={definition.formName} onChange={event => patchDefinition({ formName: event.target.value })} /></Form.Item><Form.Item label="Form code" required><Input data-testid="form-builder-code" disabled={readOnly || (employeeMode && !!definition.currentPublishedVersionId)} value={definition.formCode} onChange={event => patchDefinition({ formCode: code(event.target.value) })} /></Form.Item><Form.Item label="Use this form for" extra="Employee forms appear automatically in the matching Employee infotype after publishing."><Select data-testid="form-builder-module" disabled={readOnly || employeeMode} value={definition.moduleCode || 'RECRUITMENT'} onChange={chooseModule} options={employeeMode ? [{ value: 'EMPLOYEE', label: 'Employee additional fields' }] : [{ value: 'RECRUITMENT', label: 'Recruitment / Candidate' }, { value: 'EMPLOYEE', label: 'Employee additional fields' }]} /></Form.Item>{definition.moduleCode === 'EMPLOYEE' && <Form.Item label="Employee infotype"><Select data-testid="form-builder-employee-infotype" disabled={readOnly || (employeeMode && !!definition.currentPublishedVersionId)} value={employeeInfotype} onChange={value => patchDefinition({ purposeCode: `EMPLOYEE_INFOTYPE_${value}`, entityType: 'EMPLOYEE' })} options={[{ value: '0001', label: '0001 - Organizational Assignment' }, { value: '0002', label: '0002 - Personal Data' }, { value: '0006', label: '0006 - Addresses' }, { value: '0008', label: '0008 - Basic Pay' }, { value: '0009', label: '0009 - Bank Details' }]} /></Form.Item>}<Form.Item label="Purpose code"><Input data-testid="form-builder-purpose" disabled={readOnly || employeeMode} value={definition.purposeCode} onChange={event => patchDefinition({ purposeCode: code(event.target.value) })} /></Form.Item><Form.Item label="Entity type"><Input data-testid="form-builder-entity" disabled={readOnly || employeeMode} value={definition.entityType} onChange={event => patchDefinition({ entityType: code(event.target.value) })} /></Form.Item></div>
        </Card>
        <div className="form-builder-design-surface">
          {employeeMode && <Alert type="info" showIcon message="Existing core fields stay unchanged" description={<><p>{employeeCoreFields[employeeInfotype]?.join(", ")}</p><span>Added fields appear in the same Info Type. Use the same stable field code in the candidate form to transfer its value during joining. Required fields also appear in missing information.</span></>} />}
          <div className="form-builder-surface-head"><div><span>Form canvas</span><small>{version.sections.length} section{version.sections.length === 1 ? '' : 's'} · {version.sections.reduce((total, section) => total + section.fields.length, 0)} fields</small></div><Button icon={<PlusOutlined />} disabled={readOnly} onClick={addSection}>Add section</Button></div>
          {readOnly && <Alert showIcon type="info" message="Published versions are read-only" description={employeeMode ? "Create the next version to add, rename or disable fields. Existing employee values are kept by their stable codes." : "Create the next version to change sections or fields without affecting existing applications."} />}
        {!version.sections.length && <div className="form-builder-empty form-builder-empty-canvas"><Empty description="Add a section, then drag fields from the palette." /></div>}
        {version.sections.map((section, sectionIndex) => <Card
          key={section.id}
          size="small"
          className={`form-builder-section ${selectedSectionId === section.id ? 'active' : ''} ${dropSectionId === section.id ? 'drop-target' : ''}`}
          onClick={() => setSelectedSectionId(section.id)}
          onDragOver={event => { if (!readOnly) { event.preventDefault(); event.dataTransfer.dropEffect = dragging?.kind === 'palette' ? 'copy' : 'move'; setDropSectionId(section.id) } }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropSectionId(current => current === section.id ? null : current) }}
          onDrop={event => dropOnSection(event, section.id, sectionIndex)}
        >
          <div className="form-builder-section-head">
            <div className="form-builder-section-title"><Tooltip title="Drag to reorder section"><span className={`form-builder-drag-handle ${readOnly ? 'disabled' : ''}`} draggable={!readOnly} onDragStart={event => startDrag(event, { kind: 'section', sectionId: section.id })} onDragEnd={finishDrag}><HolderOutlined /></span></Tooltip><div><h4>{section.sectionLabel}</h4><p>{section.description || section.sectionCode}</p></div></div>
            <Space size={4} onClick={event => event.stopPropagation()}>
              <Tooltip title="Add fields to this section"><Button aria-label={`Add fields to ${section.sectionLabel}`} size="small" type="primary" disabled={readOnly} icon={<PlusOutlined />}
                onClick={() => { setSelectedSectionId(section.id); setSelectedFieldId(null); setFieldDrawer(false); setPaletteSectionId(section.id) }} /></Tooltip>
              <Tooltip title="Move section up"><Button aria-label="Move section up" size="small" icon={<ArrowUpOutlined />} disabled={readOnly || !sectionIndex} onClick={() => moveSection(section.id, -1)} /></Tooltip>
              <Tooltip title="Move section down"><Button aria-label="Move section down" size="small" icon={<ArrowDownOutlined />} disabled={readOnly || sectionIndex === version.sections.length - 1} onClick={() => moveSection(section.id, 1)} /></Tooltip>
              <Tooltip title="Edit section"><Button aria-label="Edit section" size="small" icon={<EditOutlined />} disabled={readOnly} onClick={() => setSectionEditor({ ...section })} /></Tooltip>
              <Tooltip title="Delete section"><Button aria-label="Delete section" size="small" danger icon={<DeleteOutlined />} disabled={readOnly} onClick={() => removeSection(section.id)} /></Tooltip>
            </Space>
          </div>
          {!section.fields.length ? <div className="form-builder-empty form-builder-section-dropzone"><AppstoreAddOutlined /><span>Drop a field here or select one from the left palette.</span></div> : <div className="form-builder-grid">{section.fields.map((field, fieldIndex) => <div
            key={field.id}
            draggable={!readOnly}
            style={{ gridColumn: `span ${field.widthColumns}` }}
            className={`form-builder-field ${selectedFieldId === field.id ? 'active' : ''} ${dragging?.kind === 'field' && dragging.fieldId === field.id ? 'dragging' : ''}`}
            onDragStart={event => { event.stopPropagation(); startDrag(event, { kind: 'field', fieldId: field.id, sourceSectionId: section.id }) }}
            onDragEnd={finishDrag}
            onDragOver={event => { if (!readOnly) { event.preventDefault(); autoScrollCanvas(event); event.stopPropagation(); event.dataTransfer.dropEffect = dragging?.kind === 'palette' ? 'copy' : 'move'; setDropSectionId(section.id) } }}
            onDrop={event => dropOnField(event, section.id, sectionIndex, fieldIndex)}
            onClick={event => { event.stopPropagation(); setSelectedSectionId(section.id); setSelectedFieldId(field.id); setFieldDrawer(true) }}
          >
            <div className="form-builder-field-head"><HolderOutlined className="form-builder-field-grip" /><strong title={field.label}>{field.label}{field.isRequired ? ' *' : ''}</strong><Tag>{fieldTypes.find(item => item.value === field.fieldTypeCode)?.label}</Tag></div>
            <small title={field.helpText || field.placeholder || field.stableFieldCode}>{field.helpText || field.placeholder || field.stableFieldCode}</small>
            {!readOnly && <Tooltip title="Remove field"><Button aria-label={`Remove ${field.label}`} className="form-builder-field-remove" size="small" type="text" danger icon={<DeleteOutlined />} onDragStart={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); confirmRemoveField(field) }} /></Tooltip>}
          </div>)}</div>}
          {!!section.fields.length && !readOnly && <div
            className="form-builder-append-dropzone"
            onClick={event => { event.stopPropagation(); setSelectedSectionId(section.id) }}
            onDragOver={event => { event.preventDefault(); event.stopPropagation(); autoScrollCanvas(event); event.dataTransfer.dropEffect = dragging?.kind === 'palette' ? 'copy' : 'move'; setDropSectionId(section.id) }}
            onDrop={event => dropOnSection(event, section.id, sectionIndex)}
          ><AppstoreAddOutlined /><span>Drop here to append a field</span></div>}
        </Card>)}
        </div>
      </div>}
    </div>
    </div>
    </RecruitmentEditorDrawer>
    <Modal className="recruitment-form-copy-modal" title="Create a similar candidate form" open={!!similar} width={680} okText="Create copy" confirmLoading={copying} maskClosable={!copying} closable={!copying} cancelButtonProps={{ disabled: copying }} onCancel={closeSimilar} onOk={() => void createSimilar()} okButtonProps={{ disabled: !similar?.source || !similar.sourceVersionId || !similar.targetClientId || !similar.formName.trim() || !code(similar.formCode) || copyLoading }}>
      {similar && <Form layout="vertical" className="form-copy-form">
        <Alert type="info" showIcon message="Start from an existing candidate form" description="Copies fields, options and validations into a separate draft. Review the copy before publishing it for applications." />
        <div className="form-copy-grid">
          <Form.Item label="Source client"><RecruitmentOfferClientSelect includeSetup aria-label="Form source client" allowClear={false} disabled={copying || !!boundClientId} value={similar.sourceClientId} options={[...(!boundClientId ? [{ value: 0, label: 'All permitted clients' }] : []), ...clientOptions]} onChange={value => void loadSimilarSources(value || 0)} /></Form.Item>
          <Form.Item label="Source form" required><Select aria-label="Source candidate form" showSearch optionFilterProp="label" allowClear disabled={copying} loading={copyLoading} value={similar.source?.id} placeholder={copyLoading ? 'Loading forms…' : 'Choose a saved form'} options={similarSources.map(row => ({ value: row.id, label: `${row.formName}${row.clientId === 0 ? ' · Reusable form' : similar.sourceClientId ? '' : ` · ${clients.find(client => client.id === row.clientId)?.name || row.clientName}`}` }))} notFoundContent={copyLoading ? 'Loading forms…' : 'No saved candidate forms in this scope.'} onChange={value => void selectSimilarSource(similarSources.find(row => row.id === value))} /></Form.Item>
          <Form.Item label="Target client" required><RecruitmentOfferClientSelect includeSetup aria-label="Form target client" allowClear={false} disabled={copying || !!boundClientId} value={similar.targetClientId || undefined} options={clientOptions} placeholder="Select target client" onChange={value => setSimilar(current => current ? { ...current, targetClientId: value || 0 } : current)} /></Form.Item>
          <Form.Item label="New form name" required><Input aria-label="Similar form name" disabled={copying} maxLength={180} value={similar.formName} onChange={event => setSimilar(current => current ? { ...current, formName: event.target.value } : current)} /></Form.Item>
          <Form.Item label="New form code" required><Input aria-label="Similar form code" disabled={copying} maxLength={80} value={similar.formCode} onChange={event => setSimilar(current => current ? { ...current, formCode: code(event.target.value) } : current)} /></Form.Item>
        </div>
        {copyError && <Alert type="error" showIcon message={copyError} action={<Button size="small" disabled={copying || copyLoading} onClick={() => void (similar.source ? selectSimilarSource(similar.source) : loadSimilarSources(similar.sourceClientId))}>Retry</Button>} />}
      </Form>}
    </Modal>
    <Modal title="Section properties" open={!!sectionEditor} onCancel={() => setSectionEditor(null)} onOk={saveSectionEditor}>{sectionEditor && <Form layout="vertical"><Form.Item label="Section label" required><Input value={sectionEditor.sectionLabel} onChange={event => setSectionEditor({ ...sectionEditor, sectionLabel: event.target.value })} /></Form.Item><Form.Item label="Section code"><Input value={sectionEditor.sectionCode} onChange={event => setSectionEditor({ ...sectionEditor, sectionCode: code(event.target.value) })} /></Form.Item><Form.Item label="Description"><Input.TextArea value={sectionEditor.description} onChange={event => setSectionEditor({ ...sectionEditor, description: event.target.value })} /></Form.Item></Form>}</Modal>
    <Drawer rootClassName="recruitment-section-fields-drawer" width="min(900px, 96vw)" zIndex={1100} title={`Fields · ${paletteSection?.sectionLabel || ''}`} open={!!paletteSection} onClose={() => setPaletteSectionId(null)} footer={<Button onClick={() => setPaletteSectionId(null)}>Done</Button>}>
      <div className="section-field-palette">{fieldTypes.map(item => <Button key={item.value} disabled={readOnly} icon={<PlusOutlined />} onClick={() => addField(item.value, paletteSection!.id, undefined, false)}>{item.label}</Button>)}</div>
      <div className="section-field-edit-list">{paletteSection?.fields.map(field => <div className="section-field-edit-row" key={field.id}>
        <div><Input aria-label={`Field name ${field.displayOrder}`} maxLength={180} disabled={readOnly} value={field.label} onChange={event => renameField(field.id, event.target.value)} /><small>{fieldTypes.find(item => item.value === field.fieldTypeCode)?.label} · {field.stableFieldCode}</small></div>
        <Button disabled={readOnly} onClick={() => { setSelectedFieldId(field.id); setFieldDrawer(true) }}>Details</Button>
        <Button danger disabled={readOnly} aria-label={`Remove ${field.label}`} icon={<DeleteOutlined />} onClick={() => confirmRemoveField(field)} />
      </div>)}</div>
    </Drawer>
    <Drawer rootClassName="recruitment-form-field-drawer" width="min(720px, 96vw)" zIndex={1200} title="Field properties" open={fieldDrawer && !!selectedField} onClose={() => setFieldDrawer(false)} extra={selectedField && <Space><Tooltip title="Move field up"><Button aria-label="Move field up" icon={<ArrowUpOutlined />} disabled={readOnly} onClick={() => moveField(selectedField.id, -1)} /></Tooltip><Tooltip title="Move field down"><Button aria-label="Move field down" icon={<ArrowDownOutlined />} disabled={readOnly} onClick={() => moveField(selectedField.id, 1)} /></Tooltip><Button danger icon={<DeleteOutlined />} disabled={readOnly} onClick={() => confirmRemoveField(selectedField)}>Delete</Button></Space>}>{selectedField && <FieldProperties stableCodeLocked={employeeMode && !!definition?.versions.find(version => version.id === definition.currentPublishedVersionId)?.sections.some(section => section.fields.some(field => field.stableFieldCode === selectedField.stableFieldCode))} field={selectedField} allFields={version?.sections.flatMap(section => section.fields) ?? []} lookups={lookups} clientId={definition?.clientId ?? 0} moduleCode={definition?.moduleCode} formCode={definition?.purposeCode} onAttachmentCreated={registerAttachment} readOnly={readOnly} patch={value => patchField(selectedField.id, value)} />}</Drawer>
  </section>
}

function FieldProperties({ field, allFields, lookups, clientId, moduleCode = 'RECRUITMENT', formCode = 'CANDIDATE_APPLICATION', onAttachmentCreated, readOnly, patch, stableCodeLocked = false, simple = false }: { field: DynamicFormField; allFields: DynamicFormField[]; lookups: RecruitmentOrchestrationLookups; clientId: number; moduleCode?: string; formCode?: string; onAttachmentCreated: (row: AttachmentFieldConfiguration) => void; readOnly: boolean; stableCodeLocked?: boolean; simple?: boolean; patch: (value: Partial<DynamicFormField>) => void }) {
  const [showValidation, setShowValidation] = useState(false)
  const changeLabel = (label: string) => {
    if (stableCodeLocked) return patch({ label })
    patch({ label, stableFieldCode: fieldCodeForName(label, allFields, field.id) })
  }
  const addOption = () => patch({ options: [...field.options, { id: localId(), fieldId: field.id, optionCode: '', optionLabel: '', displayOrder: field.options.length + 1, isActive: true }] })
  const patchOption = (id: number, value: Partial<DynamicFormFieldOption>) => patch({ options: field.options.map(row => row.id === id ? { ...row, ...value } : row) })
  const removeOption = (id: number) => patch({ options: field.options.filter(row => row.id !== id).map((row, index) => ({ ...row, displayOrder: index + 1 })) })
  const moveOption = (id: number, delta: number) => { const rows = [...field.options]; const index = rows.findIndex(row => row.id === id); const target = index + delta; if (index < 0 || target < 0 || target >= rows.length) return; [rows[index], rows[target]] = [rows[target], rows[index]]; patch({ options: rows.map((row, rowIndex) => ({ ...row, displayOrder: rowIndex + 1 })) }) }
  const addRule = () => patch({ validationRules: [...field.validationRules, createValidationRule(field, field.validationRules.length + 1)] })
  const patchRule = (id: number, value: Partial<DynamicFormValidationRule>) => patch({ validationRules: field.validationRules.map(row => row.id === id ? { ...row, ...value } : row) })
  const changeRuleType = (rule: DynamicFormValidationRule, ruleType: DynamicFormValidationRuleType) => patchRule(rule.id, resetValidationRule(ruleType))
  const removeRule = (id: number) => patch({ validationRules: field.validationRules.filter(row => row.id !== id).map((row, index) => ({ ...row, displayOrder: index + 1 })) })
  const comparableFields = allFields.filter(row => row.id !== field.id && row.isActive && scalarTypesCompatible(field.fieldTypeCode, row.fieldTypeCode))
  const selectedAttachment = lookups.attachmentConfigurations.find(row => row.id === field.attachmentFieldConfigurationId)
  return <Form layout="vertical"><div className="field-property-grid">
    <Form.Item label={simple ? 'Field name' : 'Field label'} required><Input data-testid="form-field-label" disabled={readOnly} value={field.label} onChange={event => changeLabel(event.target.value)} /></Form.Item>{!simple && <Form.Item label="Stable field code" required><Input data-testid="form-field-code" disabled={readOnly || stableCodeLocked} value={field.stableFieldCode} onChange={event => patch({ stableFieldCode: code(event.target.value) })} /></Form.Item>}
    <Form.Item label="Field type"><Select data-testid="form-field-type" disabled={readOnly || stableCodeLocked} value={field.fieldTypeCode} options={fieldTypes} onChange={fieldTypeCode => patch({ fieldTypeCode, options: isChoice(fieldTypeCode) ? field.options : [], lookupSourceCode: isChoice(fieldTypeCode) ? field.lookupSourceCode : '', attachmentFieldConfigurationId: fieldTypeCode === 'UPLOAD' ? field.attachmentFieldConfigurationId : null })} /></Form.Item><Form.Item label="Width"><Select data-testid="form-field-width" disabled={readOnly} value={field.widthColumns} onChange={widthColumns => patch({ widthColumns })} options={[{ value: 3, label: 'Quarter' }, { value: 4, label: 'One third' }, { value: 6, label: 'Half' }, { value: 12, label: 'Full' }]} /></Form.Item>
    <Form.Item className="wide" label="Placeholder"><Input disabled={readOnly} value={field.placeholder} onChange={event => patch({ placeholder: event.target.value })} /></Form.Item><Form.Item className="wide" label="Help text"><Input data-testid="form-field-help" disabled={readOnly} value={field.helpText} onChange={event => patch({ helpText: event.target.value })} /></Form.Item>
    <Form.Item label="Required"><Switch data-testid="form-field-required" disabled={readOnly} checked={field.isRequired} onChange={isRequired => patch({ isRequired })} /></Form.Item>{!simple && <Form.Item label="Active"><Switch disabled={readOnly} checked={field.isActive} onChange={isActive => patch({ isActive })} /></Form.Item>}
    {['TEXT', 'TEXTAREA', 'EMAIL', 'PHONE'].includes(field.fieldTypeCode) && <><Form.Item label="Minimum characters"><InputNumber disabled={readOnly} min={0} value={field.minimumLength} onChange={value => patch({ minimumLength: value == null ? null : Number(value) })} /></Form.Item><Form.Item label="Maximum characters"><InputNumber disabled={readOnly} min={1} value={field.maximumLength} onChange={value => patch({ maximumLength: value == null ? null : Number(value) })} /></Form.Item></>}
    {field.fieldTypeCode === 'NUMBER' && <><Form.Item label="Minimum value"><InputNumber disabled={readOnly} value={field.minimumNumber} onChange={value => patch({ minimumNumber: value == null ? null : Number(value) })} /></Form.Item><Form.Item label="Maximum value"><InputNumber disabled={readOnly} value={field.maximumNumber} onChange={value => patch({ maximumNumber: value == null ? null : Number(value) })} /></Form.Item></>}
    {isChoice(field.fieldTypeCode) && <Form.Item className="wide" label="Registered lookup source" extra="Leave blank to maintain normalized static options below."><Select disabled={readOnly} allowClear value={field.lookupSourceCode || undefined} placeholder="Static options" onChange={value => patch({ lookupSourceCode: value || '' })} options={lookups.lookupSources.filter(row => row.isActive).map(row => ({ value: row.sourceCode, label: row.sourceName }))} /></Form.Item>}
    {field.fieldTypeCode === 'UPLOAD' && <Form.Item className="wide" label="Global attachment field configuration" required extra={selectedAttachment ? `${selectedAttachment.allowMultiple ? `Up to ${selectedAttachment.maximumFileCount} files` : 'Single file'} · ${formatBytes(selectedAttachment.maximumFileSizeBytes)} each · ${extensions(selectedAttachment.allowedExtensionsJson)}` : 'File type, size, permissions and versioning are enforced by the global attachment system.'}>
      <Select data-testid="form-field-attachment-configuration" disabled={readOnly} showSearch optionFilterProp="label" value={field.attachmentFieldConfigurationId || undefined} onChange={attachmentFieldConfigurationId => patch({ attachmentFieldConfigurationId })} options={lookups.attachmentConfigurations.filter(row => row.isActive && (row.clientId === 0 || row.clientId === clientId)).map(row => ({ value: row.id, label: attachmentConfigurationLabel(row) }))} />
      <AttachmentConfigurationQuickAdd key={`${clientId}:${moduleCode}:${formCode}:${field.id}`} clientId={clientId} moduleCode={moduleCode} formCode={formCode} name={field.label} disabled={readOnly}
        onCreated={row => { onAttachmentCreated(row); patch({ attachmentFieldConfigurationId: row.id }) }} />
    </Form.Item>}
    {!simple && <Form.Item className="wide" label="Semantic mappings" extra="Use stable meanings such as EMAIL or RESUME so submission conversion does not depend on labels."><Select data-testid="form-field-semantics" disabled={readOnly} mode="tags" value={field.semanticCodes} onChange={values => patch({ semanticCodes: values.map(code) })} options={semanticOptions.map(value => ({ value, label: value.replaceAll('_', ' ') }))} /></Form.Item>}
  </div>
    {isChoice(field.fieldTypeCode) && !field.lookupSourceCode && <Card size="small" title="Static options" extra={<Button disabled={readOnly} size="small" icon={<PlusOutlined />} onClick={addOption}>Add option</Button>}>{!field.options.length && <Alert type="info" showIcon message="Add at least one option, or select a registered lookup source." />}{field.options.map((option, index) => <div className="field-option-row" key={option.id}><Input disabled={readOnly} value={option.optionLabel} placeholder="Label" onChange={event => patchOption(option.id, { optionLabel: event.target.value })} /><Input disabled={readOnly} value={option.optionCode} placeholder="Stored code" onChange={event => patchOption(option.id, { optionCode: code(event.target.value) })} /><Button disabled={readOnly || !index} className="order-action" icon={<ArrowUpOutlined />} onClick={() => moveOption(option.id, -1)} /><Button disabled={readOnly || index === field.options.length - 1} className="order-action" icon={<ArrowDownOutlined />} onClick={() => moveOption(option.id, 1)} /><Button disabled={readOnly} danger icon={<DeleteOutlined />} onClick={() => removeOption(option.id)} /></div>)}</Card>}
    {simple && <Button type="link" onClick={() => setShowValidation(value => !value)}>{showValidation ? 'Hide' : 'Show'} additional validation</Button>}
    {(!simple || showValidation) && <Card
      size="small"
      title="Additional validation rules"
      extra={<Button disabled={readOnly} size="small" icon={<PlusOutlined />} onClick={addRule}>Add rule</Button>}
    >
      {!field.validationRules.length && <Alert type="info" showIcon message="Add typed validation only when the standard field constraints are not enough." description="Rules and cross-field references are stored as normalized rows using stable field codes." />}
      <div className="validation-rule-list">
        {field.validationRules.map((rule, index) => <Card
          key={rule.id}
          size="small"
          type="inner"
          className="validation-rule-card"
          title={<Space><Tag color="purple">Rule {index + 1}</Tag><span>{validationRuleLabels[rule.ruleType as DynamicFormValidationRuleType] ?? rule.ruleType}</span></Space>}
          extra={<Button disabled={readOnly} danger type="text" icon={<DeleteOutlined />} onClick={() => removeRule(rule.id)}>Remove</Button>}
        >
          <div className="validation-rule-grid">
            <Form.Item label="Validation type" required>
              <Select disabled={readOnly} value={rule.ruleType as DynamicFormValidationRuleType} onChange={(value: DynamicFormValidationRuleType) => changeRuleType(rule, value)} options={validationRuleOptions(field.fieldTypeCode)} />
            </Form.Item>
            {needsComparisonOperator(rule.ruleType) && <Form.Item label="Comparison" required>
              <Select disabled={readOnly} value={rule.comparisonOperator || 'EQ'} onChange={comparisonOperator => patchRule(rule.id, { comparisonOperator })} options={comparisonOperatorOptions(field.fieldTypeCode)} />
            </Form.Item>}
            <ValidationRuleOperand
              field={field}
              rule={rule}
              comparableFields={comparableFields}
              readOnly={readOnly}
              patchRule={value => patchRule(rule.id, value)}
            />
            <Form.Item className="wide" label="User-facing error message" extra="Optional. A clear default message is used when this is blank.">
              <Input disabled={readOnly} maxLength={500} value={rule.errorMessage ?? ''} placeholder="Example: End date must be after start date." onChange={event => patchRule(rule.id, { errorMessage: event.target.value })} />
            </Form.Item>
          </div>
        </Card>)}
      </div>
    </Card>}
  </Form>
}

function ValidationRuleOperand({ field, rule, comparableFields, readOnly, patchRule }: {
  field: DynamicFormField
  rule: DynamicFormValidationRule
  comparableFields: DynamicFormField[]
  readOnly: boolean
  patchRule: (value: Partial<DynamicFormValidationRule>) => void
}) {
  const ruleType = canonicalValidationRuleType(rule.ruleType, field.fieldTypeCode, !!(rule.compareFieldCode || rule.compareFieldId))
  const selectedCompareField = comparableFields.find(row => code(row.stableFieldCode) === code(rule.compareFieldCode ?? ''))
    ?? comparableFields.find(row => row.id === rule.compareFieldId)
  if (['REQUIRED', 'EMAIL', 'PHONE', 'DATE'].includes(ruleType)) return null
  if (ruleType === 'REGEX') return <Form.Item className="wide" label="Regular-expression pattern" required extra="The server validates this expression with a bounded execution timeout."><Input disabled={readOnly} maxLength={500} value={rule.textValue ?? ''} placeholder="Example: ^[A-Z]{3}[0-9]{4}$" onChange={event => patchRule({ textValue: event.target.value })} /></Form.Item>
  if (ruleType === 'MIN_LENGTH' || ruleType === 'MAX_LENGTH') return <Form.Item label={ruleType === 'MIN_LENGTH' ? 'Minimum characters' : 'Maximum characters'} required><InputNumber disabled={readOnly} min={0} precision={0} style={{ width: '100%' }} value={rule.integerValue ?? null} onChange={value => patchRule({ integerValue: value == null ? null : Number(value) })} /></Form.Item>
  if (ruleType === 'MIN_NUMBER' || ruleType === 'MAX_NUMBER') return <Form.Item label={ruleType === 'MIN_NUMBER' ? 'Minimum number' : 'Maximum number'} required><InputNumber disabled={readOnly} style={{ width: '100%' }} value={rule.decimalValue ?? null} onChange={value => patchRule({ decimalValue: value == null ? null : Number(value) })} /></Form.Item>
  if (ruleType === 'MIN_DATE' || ruleType === 'MAX_DATE') return <Form.Item label={ruleType === 'MIN_DATE' ? 'Earliest allowed date' : 'Latest allowed date'} required><DatePicker disabled={readOnly} showTime={field.fieldTypeCode === 'DATETIME'} style={{ width: '100%' }} value={validDayjs(rule.dateValue)} onChange={value => patchRule({ dateValue: value ? (field.fieldTypeCode === 'DATE' ? value.format('YYYY-MM-DD') : value.toISOString()) : null })} /></Form.Item>
  if (ruleType === 'BOOLEAN_TRUE') return <Form.Item label="Required checkbox value"><Switch checked disabled checkedChildren="Checked" /></Form.Item>
  if (ruleType === 'COMPARE_VALUE') {
    if (isText(field.fieldTypeCode)) return <Form.Item label="Comparison value" required><Input disabled={readOnly} maxLength={500} value={rule.textValue ?? ''} onChange={event => patchRule({ textValue: event.target.value })} /></Form.Item>
    if (field.fieldTypeCode === 'NUMBER') return <Form.Item label="Comparison value" required><InputNumber disabled={readOnly} style={{ width: '100%' }} value={rule.decimalValue ?? null} onChange={value => patchRule({ decimalValue: value == null ? null : Number(value) })} /></Form.Item>
    if (isDate(field.fieldTypeCode)) return <Form.Item label="Comparison value" required><DatePicker disabled={readOnly} showTime={field.fieldTypeCode === 'DATETIME'} style={{ width: '100%' }} value={validDayjs(rule.dateValue)} onChange={value => patchRule({ dateValue: value ? (field.fieldTypeCode === 'DATE' ? value.format('YYYY-MM-DD') : value.toISOString()) : null })} /></Form.Item>
    if (field.fieldTypeCode === 'CHECKBOX') return <Form.Item label="Comparison value" required><Select disabled={readOnly} value={rule.booleanValue == null ? undefined : String(rule.booleanValue)} onChange={value => patchRule({ booleanValue: value === 'true' })} options={[{ value: 'true', label: 'Checked / true' }, { value: 'false', label: 'Not checked / false' }]} /></Form.Item>
  }
  if (ruleType === 'COMPARE_FIELD') return <>
    <Form.Item className="wide" label="Comparison field" required extra="The stable field code is stored, so reordering or cloning the form does not break this rule.">
      <Select
        disabled={readOnly}
        showSearch
        optionFilterProp="label"
        value={code(selectedCompareField?.stableFieldCode ?? rule.compareFieldCode ?? '') || undefined}
        placeholder="Select another compatible field"
        onChange={(compareFieldCode: string) => {
          const selected = comparableFields.find(row => code(row.stableFieldCode) === code(compareFieldCode))
          patchRule({ compareFieldCode: selected ? code(selected.stableFieldCode) : code(compareFieldCode), compareFieldId: selected?.id ?? null })
        }}
        options={comparableFields.map(row => ({ value: code(row.stableFieldCode), label: `${row.label} · ${code(row.stableFieldCode)} · ${fieldTypes.find(type => type.value === row.fieldTypeCode)?.label ?? row.fieldTypeCode}` }))}
      />
    </Form.Item>
    {!comparableFields.length && <Alert className="wide" type="warning" showIcon message="No compatible comparison field is available." description="Add another active field with the same scalar data type, then return to this rule." />}
  </>
  return null
}

function createValidationRule(field: DynamicFormField, displayOrder: number): DynamicFormValidationRule {
  const ruleType: DynamicFormValidationRuleType = field.fieldTypeCode === 'EMAIL' ? 'EMAIL' : field.fieldTypeCode === 'PHONE' ? 'PHONE' : isDate(field.fieldTypeCode) ? 'DATE' : 'REQUIRED'
  return {
    id: localId(), fieldId: field.id, ruleType, comparisonOperator: defaultComparisonOperator(ruleType),
    compareFieldId: null, compareFieldCode: '', textValue: null, integerValue: null, decimalValue: null,
    dateValue: null, booleanValue: null, errorMessage: '', displayOrder,
  }
}

function resetValidationRule(ruleType: DynamicFormValidationRuleType): Partial<DynamicFormValidationRule> {
  return {
    ruleType, comparisonOperator: defaultComparisonOperator(ruleType), compareFieldId: null, compareFieldCode: '',
    textValue: null, integerValue: null, decimalValue: null, dateValue: null,
    booleanValue: ruleType === 'BOOLEAN_TRUE' ? true : null,
  }
}

function defaultComparisonOperator(ruleType: DynamicFormValidationRuleType) {
  if (ruleType === 'REGEX') return 'MATCHES'
  if (['MIN_LENGTH', 'MIN_NUMBER', 'MIN_DATE'].includes(ruleType)) return 'GTE'
  if (['MAX_LENGTH', 'MAX_NUMBER', 'MAX_DATE'].includes(ruleType)) return 'LTE'
  if (['BOOLEAN_TRUE', 'COMPARE_VALUE', 'COMPARE_FIELD'].includes(ruleType)) return 'EQ'
  return ''
}

function needsComparisonOperator(ruleType: string) {
  return ruleType === 'COMPARE_VALUE' || ruleType === 'COMPARE_FIELD' || ruleType === 'EQUALS' || ruleType === 'NOT_EQUALS'
}

function comparisonOperatorOptions(fieldType: DynamicFormFieldTypeCode) {
  const options = [{ value: 'EQ', label: 'Equals' }, { value: 'NE', label: 'Does not equal' }]
  if (fieldType === 'NUMBER' || isDate(fieldType)) options.push(
    { value: 'GT', label: 'Greater than / after' }, { value: 'GTE', label: 'Greater than or equal / on or after' },
    { value: 'LT', label: 'Less than / before' }, { value: 'LTE', label: 'Less than or equal / on or before' },
  )
  return options
}

function validDayjs(value?: string | null) {
  if (!value) return null
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed : null
}

function canonicalValidationRuleType(ruleType: string, fieldType: DynamicFormFieldTypeCode, hasCompareField: boolean): string {
  const value = code(ruleType)
  if (value === 'PATTERN') return 'REGEX'
  if (value === 'MIN' || value === 'MINIMUM') return isText(fieldType) ? 'MIN_LENGTH' : fieldType === 'NUMBER' ? 'MIN_NUMBER' : isDate(fieldType) ? 'MIN_DATE' : value
  if (value === 'MAX' || value === 'MAXIMUM') return isText(fieldType) ? 'MAX_LENGTH' : fieldType === 'NUMBER' ? 'MAX_NUMBER' : isDate(fieldType) ? 'MAX_DATE' : value
  if (value === 'EQUALS' || value === 'NOT_EQUALS') return hasCompareField ? 'COMPARE_FIELD' : 'COMPARE_VALUE'
  if (value === 'SCALAR_COMPARE') return 'COMPARE_VALUE'
  if (value === 'CROSS_FIELD_COMPARE') return 'COMPARE_FIELD'
  return value
}

function normalizeVersionValidationRules(version: DynamicFormVersion): DynamicFormVersion {
  const fields = version.sections.flatMap(section => section.fields)
  const fieldById = new Map(fields.map(field => [field.id, field]))
  const fieldByCode = new Map(fields.map(field => [code(field.stableFieldCode), field]))
  return {
    ...version,
    sections: version.sections.map(section => ({
      ...section,
      fields: section.fields.map(field => ({
        ...field,
        validationRules: (field.validationRules ?? []).map((rule, index) => {
          const compareCode = code(rule.compareFieldCode ?? '')
          const compareField = (compareCode ? fieldByCode.get(compareCode) : undefined)
            ?? (rule.compareFieldId != null ? fieldById.get(rule.compareFieldId) : undefined)
          const ruleType = canonicalValidationRuleType(rule.ruleType, field.fieldTypeCode, !!(compareCode || rule.compareFieldId))
          const usesCompareField = ruleType === 'COMPARE_FIELD'
          return {
            ...rule,
            fieldId: field.id,
            ruleType,
            compareFieldId: usesCompareField ? compareField?.id ?? null : null,
            compareFieldCode: usesCompareField ? code(compareField?.stableFieldCode ?? compareCode) : '',
            comparisonOperator: code(rule.ruleType) === 'EQUALS' ? 'EQ' : code(rule.ruleType) === 'NOT_EQUALS' ? 'NE' : rule.comparisonOperator || defaultComparisonOperator(ruleType as DynamicFormValidationRuleType),
            displayOrder: index + 1,
          }
        }),
      })),
    })),
  }
}

function withStableValidationReferences(version: DynamicFormVersion) {
  const fields = version.sections.flatMap(section => section.fields)
  const reserved = new Set(fields.map(field => code(field.stableFieldCode)))
  const seen = new Set<string>(), fieldCodes = new Map<number, string>()
  for (const field of [...fields].sort((a, b) => Number(b.id > 0) - Number(a.id > 0))) {
    const base = code(field.stableFieldCode || field.label).slice(0, 120) || `FIELD_${Math.abs(field.id)}`
    let next = base
    if (seen.has(next)) for (let suffix = 2; ; suffix++) {
      next = `${base.slice(0, 119 - String(suffix).length)}_${suffix}`
      if (!reserved.has(next) && !seen.has(next)) break
    }
    seen.add(next); reserved.add(next); fieldCodes.set(field.id, next)
  }
  return normalizeVersionValidationRules({ ...version, sections: version.sections.map(section => ({ ...section,
    fields: section.fields.map(field => ({ ...field, stableFieldCode: fieldCodes.get(field.id)!,
      validationRules: (field.validationRules || []).map(rule => ({ ...rule,
        compareFieldCode: rule.compareFieldId != null ? fieldCodes.get(rule.compareFieldId) ?? rule.compareFieldCode : rule.compareFieldCode,
      })),
    })),
  })) })
}

function blankDefinition(clientId: number, clientName: string): DynamicFormDefinition {
  return { id: 0, clientId, clientName, moduleCode: 'RECRUITMENT', formCode: '', formName: '', purposeCode: 'CANDIDATE_APPLICATION', entityType: 'CANDIDATE', status: 'Active', requiresEmailVerification: true, currentPublishedVersionId: null, versions: [] }
}
function blankVersion(formDefinitionId: number): DynamicFormVersion {
  const sectionId = localId()
  return { id: 0, formDefinitionId, versionNumber: 1, status: 'Draft', sections: [{ id: sectionId, formVersionId: 0, sectionCode: 'PERSONAL_DETAILS', sectionLabel: 'Personal details', description: '', displayOrder: 1, fields: [] }] }
}
function withCandidateMappings(version: DynamicFormVersion): DynamicFormVersion {
  const aliases: Record<string, string> = { CONTACT: 'PHONE', CONTACT_NUMBER: 'PHONE', MOBILE: 'PHONE', MOBILE_NUMBER: 'PHONE',
    EMAIL_ADDRESS: 'EMAIL', YEAR_OF_EXPERIENCE: 'TOTAL_EXPERIENCE_YEARS', YEARS_OF_EXPERIENCE: 'TOTAL_EXPERIENCE_YEARS', NOTICE_PERIOD: 'NOTICE_PERIOD_DAYS' }
  const sections = version.sections.map(section => ({ ...section, fields: section.fields.map(field => {
    const inferred = [code(field.stableFieldCode), code(field.label)].map(value => aliases[value] || value).find(value => semanticOptions.includes(value))
    const semanticCodes = field.semanticCodes?.length ? field.semanticCodes.map(code) : inferred ? [inferred] : []
    return { ...field, semanticCodes, isRequired: semanticCodes.includes('FIRST_NAME') ? true : field.isRequired }
  }) }))
  if (sections.length && !sections.some(section => section.fields.some(field => field.isActive && field.semanticCodes.includes('FIRST_NAME')))) {
    const firstName = standardCandidateVersion(version.formDefinitionId, null).sections[0].fields.find(field => field.semanticCodes.includes('FIRST_NAME'))!
    sections[0].fields = [{ ...firstName, sectionId: sections[0].id, displayOrder: 0 }, ...sections[0].fields]
  }
  return { ...version, sections }
}
function standardCandidateVersion(formDefinitionId: number, resumeConfigurationId: number | null): DynamicFormVersion {
  const version = blankVersion(formDefinitionId)
  const section = version.sections[0]
  const field = (fieldTypeCode: DynamicFormFieldTypeCode, stableFieldCode: string, label: string, displayOrder: number, widthColumns: number, isRequired: boolean): DynamicFormField => ({
    id: localId(), formVersionId: version.id, sectionId: section.id, fieldTypeCode, stableFieldCode, label, placeholder: '', helpText: '', isRequired,
    displayOrder, widthColumns, minimumLength: null, maximumLength: null, minimumNumber: fieldTypeCode === 'NUMBER' ? 0 : null, maximumNumber: null,
    minimumDate: null, maximumDate: null, attachmentFieldConfigurationId: null, lookupSourceCode: '', isActive: true,
    options: [], semanticCodes: [stableFieldCode], validationRules: [],
  })
  section.fields = [
    field('TEXT', 'FIRST_NAME', 'First name', 1, 6, true),
    field('TEXT', 'LAST_NAME', 'Last name', 2, 6, true),
    field('EMAIL', 'EMAIL', 'Email', 3, 6, true),
    field('PHONE', 'PHONE', 'Contact number', 4, 6, true),
    { ...field('TEXT', 'CURRENT_COMPANY', 'Current company', 5, 6, true), placeholder: 'Company name or Fresher' },
    { ...field('NUMBER', 'TOTAL_EXPERIENCE_YEARS', 'Years of experience', 6, 6, true), helpText: 'Enter 0 if you are a fresher.' },
    { ...field('NUMBER', 'EXPECTED_CTC', 'Expected CTC', 7, 6, true), helpText: 'Enter annual CTC in INR; 0 is accepted.' },
    { ...field('NUMBER', 'CURRENT_CTC', 'Current CTC', 8, 6, true), helpText: 'Enter annual CTC in INR; 0 is accepted.' },
    { ...field('NUMBER', 'NOTICE_PERIOD_DAYS', 'Notice period', 9, 6, true), helpText: 'Enter days; use 0 if you can join immediately.' },
  ]
  if (resumeConfigurationId) section.fields.unshift({
    ...field('UPLOAD', 'RESUME', 'Resume / CV', 1, 12, true),
    attachmentFieldConfigurationId: resumeConfigurationId,
    helpText: 'Upload PDF, DOC, DOCX, ODT, RTF or TXT. Your resume is parsed to prefill this form and support ATS matching.',
  })
  section.fields = section.fields.map((row, index) => ({ ...row, displayOrder: index + 1 }))
  return version
}
function cloneVersion(source: DynamicFormVersion, formDefinitionId: number): DynamicFormVersion {
  const sourceFields = source.sections.flatMap(section => section.fields)
  const newIdByField = new Map(sourceFields.map(field => [field, localId()]))
  const sourceFieldById = new Map(sourceFields.map(field => [field.id, field]))
  const sourceFieldByCode = new Map(sourceFields.map(field => [code(field.stableFieldCode), field]))
  const sections = source.sections.map((section, sectionIndex) => {
    const sectionId = localId()
    return {
      ...section,
      id: sectionId,
      formVersionId: 0,
      displayOrder: sectionIndex + 1,
      fields: section.fields.map((field, fieldIndex) => {
        const fieldId = newIdByField.get(field)!
        return {
          ...field,
          id: fieldId,
          formVersionId: 0,
          sectionId,
          displayOrder: fieldIndex + 1,
          options: field.options.map((option, index) => ({ ...option, id: localId(), fieldId, displayOrder: index + 1 })),
          validationRules: (field.validationRules ?? []).map((rule, index) => {
            const compareCode = code(rule.compareFieldCode ?? '')
            const comparedSourceField = (compareCode ? sourceFieldByCode.get(compareCode) : undefined)
              ?? (rule.compareFieldId != null ? sourceFieldById.get(rule.compareFieldId) : undefined)
            const compareFieldId = comparedSourceField ? newIdByField.get(comparedSourceField) ?? null : null
            return {
              ...rule,
              id: localId(),
              fieldId,
              compareFieldId,
              compareFieldCode: code(comparedSourceField?.stableFieldCode ?? compareCode),
              displayOrder: index + 1,
            }
          }),
        }
      }),
    }
  })
  return normalizeVersionValidationRules({ id: 0, formDefinitionId, versionNumber: source.versionNumber + 1, status: 'Draft', sections })
}
function validate(definition: DynamicFormDefinition, version: DynamicFormVersion) {
  if (!definition.clientId || !definition.formName.trim() || !code(definition.formCode || definition.formName)) return 'Client, form name and form code are required.'
  if (!version.sections.length) return 'Add at least one section.'
  const fields = version.sections.flatMap(section => section.fields)
  if (!fields.length) return 'Add at least one field.'
  if (fields.some(field => !field.label.trim() || !code(field.stableFieldCode))) return 'Every field needs a label and stable field code.'
  if (new Set(fields.map(field => code(field.stableFieldCode))).size !== fields.length) return 'Stable field codes must be unique within a form version.'
  if (fields.some(field => isChoice(field.fieldTypeCode) && !field.lookupSourceCode && !field.options.length)) return 'Every choice field needs static options or a registered lookup source.'
  if (fields.some(field => field.fieldTypeCode === 'UPLOAD' && !field.attachmentFieldConfigurationId)) return 'Every upload field must use a global attachment field configuration.'
  if (fields.some(field => field.maximumLength && field.minimumLength && field.maximumLength < field.minimumLength)) return 'A field maximum length cannot be below its minimum.'
  if (fields.some(field => field.maximumNumber != null && field.minimumNumber != null && field.maximumNumber < field.minimumNumber)) return 'A field maximum value cannot be below its minimum.'
  for (const field of fields) {
    for (const rule of field.validationRules ?? []) {
      const ruleError = validateRule(field, rule, fields)
      if (ruleError) return `${field.label}: ${ruleError}`
    }
  }
  return ''
}

function validateRule(field: DynamicFormField, rule: DynamicFormValidationRule, fields: DynamicFormField[]) {
  const compareCode = code(rule.compareFieldCode ?? '')
  const compareField = (compareCode ? fields.find(row => code(row.stableFieldCode) === compareCode) : undefined)
    ?? (rule.compareFieldId != null ? fields.find(row => row.id === rule.compareFieldId) : undefined)
  const ruleType = canonicalValidationRuleType(rule.ruleType, field.fieldTypeCode, !!(compareCode || rule.compareFieldId))
  const available = validationRuleOptions(field.fieldTypeCode).some(option => option.value === ruleType)
  if (!available) return `Validation type ${ruleType || '(blank)'} is not compatible with this field type.`
  if ((rule.errorMessage ?? '').length > 500) return 'Validation error messages cannot exceed 500 characters.'
  if (ruleType === 'REGEX' && !rule.textValue?.trim()) return 'Enter a regular-expression pattern.'
  if ((ruleType === 'MIN_LENGTH' || ruleType === 'MAX_LENGTH') && (rule.integerValue == null || !Number.isInteger(rule.integerValue) || rule.integerValue < 0)) return 'Enter a non-negative whole-number length.'
  if ((ruleType === 'MIN_NUMBER' || ruleType === 'MAX_NUMBER') && (rule.decimalValue == null || !Number.isFinite(Number(rule.decimalValue)))) return 'Enter a valid numeric limit.'
  if ((ruleType === 'MIN_DATE' || ruleType === 'MAX_DATE') && !validDayjs(rule.dateValue)) return 'Select a valid date limit.'
  if (ruleType === 'COMPARE_VALUE') {
    if (!comparisonOperatorOptions(field.fieldTypeCode).some(option => option.value === rule.comparisonOperator)) return 'Select a supported comparison.'
    if (isText(field.fieldTypeCode) && rule.textValue == null) return 'Enter the text comparison value.'
    if (field.fieldTypeCode === 'NUMBER' && (rule.decimalValue == null || !Number.isFinite(Number(rule.decimalValue)))) return 'Enter a valid numeric comparison value.'
    if (isDate(field.fieldTypeCode) && !validDayjs(rule.dateValue)) return 'Select a valid date comparison value.'
    if (field.fieldTypeCode === 'CHECKBOX' && rule.booleanValue == null) return 'Select the checkbox comparison value.'
  }
  if (ruleType === 'COMPARE_FIELD') {
    if (!compareField) return 'Select a comparison field from this form version.'
    if (compareField.id === field.id) return 'A field cannot be compared with itself.'
    if (!compareField.isActive || !scalarTypesCompatible(field.fieldTypeCode, compareField.fieldTypeCode)) return 'The comparison field must be active and use a compatible scalar data type.'
    if (!comparisonOperatorOptions(field.fieldTypeCode).some(option => option.value === rule.comparisonOperator)) return 'Select a supported field comparison.'
  }
  return ''
}
function extensions(value: string) { try { return (JSON.parse(value) as string[]).map(item => `.${item}`).join(', ') } catch { return 'Configured types' } }
function formatBytes(value: number) { return value >= 1024 * 1024 ? `${(value / (1024 * 1024)).toFixed(value % (1024 * 1024) ? 1 : 0)} MB` : `${Math.ceil(value / 1024)} KB` }
