import { useMemo, useState } from 'react'
import { DeleteOutlined, EyeOutlined, FileDoneOutlined, InboxOutlined, LoadingOutlined, SyncOutlined } from '@ant-design/icons'
import { Button, Checkbox, Form, Input, InputNumber, Popconfirm, Progress, Radio, Select, Space, Tag, Typography, Upload } from 'antd'
import type { UploadRequestOption } from 'rc-upload/lib/interface'
import type {
  DynamicFormField, DynamicFormVersion, DynamicLookupOption, PublicFormValue, PublicUploadedFile, PublicUploadMetadata,
} from '../types/recruitmentOrchestration'
import './RecruitmentOrchestration.css'

type Props = {
  form: DynamicFormVersion
  values: PublicFormValue[]
  files: PublicUploadedFile[]
  disabled?: boolean
  lockedSemanticCodes?: string[]
  prioritizedSemanticCodes?: string[]
  onChange: (values: PublicFormValue[]) => void
  onUpload: (field: DynamicFormField, file: File, metadata: PublicUploadMetadata, onProgress: (percent: number) => void) => Promise<{ ok: boolean; error?: string }>
  onPreviewFile?: (field: DynamicFormField, file: PublicUploadedFile) => Promise<void> | void
  onRemoveFile?: (field: DynamicFormField, file: PublicUploadedFile) => Promise<{ ok: boolean; error?: string }>
  onLoadOptions?: (field: DynamicFormField, search: string) => Promise<DynamicLookupOption[]>
}

export default function RecruitmentDynamicForm({ form, values, files, disabled = false, lockedSemanticCodes = [], prioritizedSemanticCodes = [], onChange, onUpload, onPreviewFile, onRemoveFile, onLoadOptions }: Props) {
  const [remoteOptions, setRemoteOptions] = useState<Record<number, DynamicLookupOption[]>>({})
  const [searching, setSearching] = useState<Record<number, boolean>>({})
  const [uploadMetadata, setUploadMetadata] = useState<Record<number, PublicUploadMetadata>>({})
  const [uploadErrors, setUploadErrors] = useState<Record<number, string>>({})
  const [removingFiles, setRemovingFiles] = useState<Record<string, boolean>>({})
  const [uploadingFields, setUploadingFields] = useState<Record<number, boolean>>({})
  const [uploadProgress, setUploadProgress] = useState<Record<number, number>>({})
  const valueMap = useMemo(() => new Map(values.map(row => [row.fieldId, row])), [values])
  const priority = useMemo(() => new Set(prioritizedSemanticCodes.map(code => code.toUpperCase())), [prioritizedSemanticCodes])
  const orderedSections = useMemo(() => [...form.sections].sort((left, right) => {
    const leftPriority = left.fields.some(field => field.semanticCodes.some(code => priority.has(code.toUpperCase())))
    const rightPriority = right.fields.some(field => field.semanticCodes.some(code => priority.has(code.toUpperCase())))
    return Number(rightPriority) - Number(leftPriority) || left.displayOrder - right.displayOrder
  }), [form.sections, priority])

  const patch = (fieldId: number, value: Partial<PublicFormValue>) => {
    const next = values.filter(row => row.fieldId !== fieldId)
    onChange([...next, { fieldId, ...value }])
  }
  const search = async (field: DynamicFormField, term: string) => {
    if (!field.lookupSourceCode || !onLoadOptions) return
    setSearching(current => ({ ...current, [field.id]: true }))
    try {
      const options = await onLoadOptions(field, term)
      setRemoteOptions(current => ({ ...current, [field.id]: options }))
    } finally {
      setSearching(current => ({ ...current, [field.id]: false }))
    }
  }
  const patchUploadMetadata = (fieldId: number, value: Partial<PublicUploadMetadata>) => {
    setUploadMetadata(current => ({ ...current, [fieldId]: { ...(current[fieldId] ?? { documentNumber: '' }), ...value } }))
    setUploadErrors(current => ({ ...current, [fieldId]: '' }))
  }
  const uploader = (field: DynamicFormField, metadata: PublicUploadMetadata) => async ({ file, onProgress, onSuccess, onError }: UploadRequestOption) => {
    if (typeof file === 'string' || !(file instanceof Blob)) return onError?.(new Error('The selected file is invalid.'))
    const selected = file instanceof File ? file : new File([file], 'upload')
    const validationError = validateUploadMetadata(field, metadata) || validateUpload(field, selected, files.filter(row => row.fieldId === field.id))
    if (validationError) {
      setUploadErrors(current => ({ ...current, [field.id]: validationError }))
      return onError?.(new Error(validationError))
    }
    setUploadingFields(current => ({ ...current, [field.id]: true }))
    setUploadProgress(current => ({ ...current, [field.id]: 0 }))
    const result = await onUpload(field, selected, metadata, percent => {
      setUploadProgress(current => ({ ...current, [field.id]: percent }))
      onProgress?.({ percent })
    })
    setUploadingFields(current => ({ ...current, [field.id]: false }))
    if (result.ok) {
      setUploadErrors(current => ({ ...current, [field.id]: '' }))
      setUploadMetadata(current => ({ ...current, [field.id]: { documentNumber: '' } }))
      onSuccess?.({})
    } else {
      const error = result.error || 'Upload failed.'
      setUploadErrors(current => ({ ...current, [field.id]: error }))
      onError?.(new Error(error))
    }
  }

  return <div>{orderedSections.map(section => <section className="public-form-section" key={section.id}>
    <h3>{section.sectionLabel}</h3>{section.description && <p>{section.description}</p>}
    <div className="public-form-grid">{[...section.fields].filter(field => field.isActive).sort((left, right) => {
      const leftPriority = left.semanticCodes.some(code => priority.has(code.toUpperCase()))
      const rightPriority = right.semanticCodes.some(code => priority.has(code.toUpperCase()))
      return Number(rightPriority) - Number(leftPriority) || left.displayOrder - right.displayOrder
    }).map(field => {
      const answer = valueMap.get(field.id); const uploaded = files.filter(row => row.fieldId === field.id)
      const fieldDisabled = disabled || field.semanticCodes.some(code => lockedSemanticCodes.includes(code))
      const metadata = uploadMetadata[field.id] ?? { documentNumber: '' }
      const usesLookup = Boolean(field.lookupSourceCode)
      const maximumFiles = Math.max(1, field.attachmentConstraints?.maximumFileCount ?? 1)
      const uploadCapacityReached = field.fieldTypeCode === 'UPLOAD' && uploaded.length >= maximumFiles
      const uploadBusy = Boolean(uploadingFields[field.id])
      const isResume = field.semanticCodes.some(code => code.toUpperCase() === 'RESUME') || field.stableFieldCode.toUpperCase().includes('RESUME')
      const isCtc = field.fieldTypeCode === 'NUMBER' && [...field.semanticCodes, field.stableFieldCode].some(code => ['CURRENT_CTC', 'EXPECTED_CTC'].includes(code.toUpperCase()))
      const isNotice = field.fieldTypeCode === 'NUMBER' && [...field.semanticCodes, field.stableFieldCode].some(code => code.toUpperCase() === 'NOTICE_PERIOD_DAYS')
      const isExperienceYears = field.fieldTypeCode === 'NUMBER' && [...field.semanticCodes, field.stableFieldCode].some(code => code.toUpperCase() === 'TOTAL_EXPERIENCE_YEARS')
      const staticOptions = [...field.options].filter(row => row.isActive).sort((a, b) => a.displayOrder - b.displayOrder).map(row => ({ value: row.id, label: row.optionLabel }))
      return <Form.Item key={field.id} data-testid={`dynamic-field-${field.stableFieldCode}`} style={{ gridColumn: `span ${Math.max(1, Math.min(12, field.widthColumns))}` }} label={field.label} required={field.isRequired} extra={isCtc ? <>{field.helpText}<div>Enter annual CTC in INR. For example, 12 LPA = 1200000.</div></> : field.helpText}>
        {field.fieldTypeCode === 'TEXT' && <Input disabled={fieldDisabled} value={answer?.textValue ?? ''} placeholder={field.placeholder} minLength={field.minimumLength ?? undefined} maxLength={field.maximumLength ?? undefined} onChange={event => patch(field.id, { textValue: event.target.value })} />}
        {field.fieldTypeCode === 'TEXTAREA' && <Input.TextArea disabled={fieldDisabled} rows={4} value={answer?.textValue ?? ''} placeholder={field.placeholder} minLength={field.minimumLength ?? undefined} maxLength={field.maximumLength ?? undefined} onChange={event => patch(field.id, { textValue: event.target.value })} />}
        {field.fieldTypeCode === 'EMAIL' && <Input disabled={fieldDisabled} type="email" value={answer?.textValue ?? ''} placeholder={field.placeholder || 'name@example.com'} onChange={event => patch(field.id, { textValue: event.target.value })} />}
        {field.fieldTypeCode === 'PHONE' && <Input disabled={fieldDisabled} type="tel" value={answer?.textValue ?? ''} placeholder={field.placeholder || 'Mobile number'} onChange={event => patch(field.id, { textValue: event.target.value })} />}
        {field.fieldTypeCode === 'NUMBER' && <InputNumber disabled={disabled} style={{ width: '100%' }} addonAfter={isCtc ? 'INR/year' : isNotice ? 'Days' : isExperienceYears ? 'Years' : undefined} min={field.minimumNumber ?? undefined} max={field.maximumNumber ?? undefined} value={answer?.decimalValue ?? answer?.integerValue ?? undefined} placeholder={field.placeholder} onChange={decimalValue => patch(field.id, { decimalValue: decimalValue == null ? null : Number(decimalValue), integerValue: null })} />}
        {field.fieldTypeCode === 'DATE' && <Input disabled={disabled} type="date" min={field.minimumDate?.slice(0, 10)} max={field.maximumDate?.slice(0, 10)} value={answer?.dateValue?.slice(0, 10) ?? ''} onChange={event => patch(field.id, { dateValue: event.target.value })} />}
        {field.fieldTypeCode === 'DATETIME' && <Input disabled={disabled} type="datetime-local" min={field.minimumDate?.slice(0, 16)} max={field.maximumDate?.slice(0, 16)} value={answer?.dateTimeValue?.slice(0, 16) ?? ''} onChange={event => patch(field.id, { dateTimeValue: event.target.value })} />}
        {(field.fieldTypeCode === 'SEARCH_SELECT' || field.fieldTypeCode === 'MULTI_SELECT') && <Select<string | number | Array<string | number>>
          disabled={disabled}
          mode={field.fieldTypeCode === 'MULTI_SELECT' ? 'multiple' : undefined}
          showSearch
          filterOption={!usesLookup}
          optionFilterProp="label"
          loading={searching[field.id]}
          onFocus={() => usesLookup && void search(field, '')}
          onSearch={term => usesLookup && void search(field, term)}
          value={field.fieldTypeCode === 'MULTI_SELECT'
            ? (usesLookup ? answer?.selectedOptionValues ?? [] : answer?.selectedOptionIds ?? [])
            : (usesLookup ? answer?.selectedOptionValues?.[0] : answer?.selectedOptionIds?.[0])}
          placeholder={field.placeholder || 'Select'}
          onChange={selected => {
            const list = Array.isArray(selected) ? selected : selected == null ? [] : [selected]
            patch(field.id, usesLookup
              ? { selectedOptionValues: list.map(String), selectedOptionIds: [] }
              : { selectedOptionIds: list.map(Number), selectedOptionValues: [] })
          }}
          options={usesLookup
            ? (remoteOptions[field.id] ?? []).map(row => ({ value: row.value, label: row.label }))
            : staticOptions}
        />}
        {field.fieldTypeCode === 'RADIO' && <Radio.Group disabled={disabled} value={answer?.selectedOptionIds?.[0]} onChange={event => patch(field.id, { selectedOptionIds: [Number(event.target.value)] })} options={staticOptions} />}
        {field.fieldTypeCode === 'CHECKBOX' && <Checkbox disabled={disabled} checked={Boolean(answer?.booleanValue)} onChange={event => patch(field.id, { booleanValue: event.target.checked })}>{field.placeholder || field.label}</Checkbox>}
        {field.fieldTypeCode === 'UPLOAD' && <div className="public-upload-box">
          {!!uploaded.length && <div className="public-upload-file-list">{uploaded.map(file => {
            const publicId = file.attachmentPublicId || file.publicId || ''
            const key = publicId || `${field.id}-${file.originalFileName}`
            return <div className="public-upload-file-row" key={key}>
              <Tag icon={<FileDoneOutlined />} color="green">{file.originalFileName}</Tag>
              <Space size={4} wrap>
                {onPreviewFile && <Button size="small" icon={<EyeOutlined />} onClick={() => void onPreviewFile(field, file)}>Preview</Button>}
                {onRemoveFile && <Popconfirm title={isResume ? 'Re-upload this resume?' : 'Remove this file?'} description={isResume ? 'The current resume will be removed. You can then choose and parse the corrected resume.' : 'You can upload another file after removing it.'} okText={isResume ? 'Continue' : 'Remove'} okButtonProps={{ danger: true }} onConfirm={async () => {
                  setRemovingFiles(current => ({ ...current, [key]: true }))
                  const result = await onRemoveFile(field, file)
                  setRemovingFiles(current => ({ ...current, [key]: false }))
                  setUploadErrors(current => ({ ...current, [field.id]: result.ok ? '' : result.error || 'Unable to remove the file.' }))
                }}><Button size="small" danger icon={isResume ? <SyncOutlined /> : <DeleteOutlined />} loading={removingFiles[key]}>{isResume ? 'Re-upload' : 'Remove'}</Button></Popconfirm>}
              </Space>
            </div>
          })}</div>}
          {requiresUploadMetadata(field) && <div className="public-upload-metadata" data-testid={`upload-metadata-${field.stableFieldCode}`}>
            {field.attachmentConstraints?.requiresDocumentNumber && <label><span>Credential / document number <b aria-hidden="true">*</b></span><Input disabled={disabled} value={metadata.documentNumber} onChange={event => patchUploadMetadata(field.id, { documentNumber: event.target.value })} placeholder="Enter the number shown on the certificate" /></label>}
            {field.attachmentConstraints?.requiresIssueDate && <label><span>Issue date <b aria-hidden="true">*</b></span><Input disabled={disabled} type="date" max={metadata.expiryDate || undefined} value={metadata.issueDate ?? ''} onChange={event => patchUploadMetadata(field.id, { issueDate: event.target.value || null })} /></label>}
            {field.attachmentConstraints?.requiresExpiryDate && <label><span>Expiry date <b aria-hidden="true">*</b></span><Input disabled={disabled} type="date" min={metadata.issueDate || undefined} value={metadata.expiryDate ?? ''} onChange={event => patchUploadMetadata(field.id, { expiryDate: event.target.value || null })} /></label>}
          </div>}
          {uploadErrors[field.id] && <Typography.Text className="public-upload-error" type="danger" role="alert">{uploadErrors[field.id]}</Typography.Text>}
          {uploadBusy && <div className="public-upload-progress" role="status" aria-live="polite"><Progress percent={uploadProgress[field.id] ?? 0} status="active" size="small" /><Typography.Text><LoadingOutlined /> {(uploadProgress[field.id] ?? 0) < 100 ? 'Uploading resume…' : 'Upload complete. Parsing resume and prefilling details…'}</Typography.Text></div>}
          {!uploadCapacityReached && <Upload.Dragger disabled={disabled || uploadBusy} multiple={Boolean(field.attachmentConstraints?.allowMultiple)} maxCount={maximumFiles} accept={uploadAccept(field)} showUploadList={false} customRequest={uploader(field, metadata)}><p className="ant-upload-drag-icon"><InboxOutlined /></p><p>{uploadBusy ? 'Resume processing in progress' : uploaded.length ? 'Add another file' : 'Choose or drop file here'}</p><small>{uploadRuleSummary(field)}</small></Upload.Dragger>}
          {uploadCapacityReached && <Typography.Text type="secondary">The current document is already attached.</Typography.Text>}
        </div>}
      </Form.Item>
    })}</div>
  </section>)}</div>
}

export function validateDynamicForm(form: DynamicFormVersion, values: PublicFormValue[], files: PublicUploadedFile[]) {
  const valueMap = new Map(values.map(row => [row.fieldId, row]))
  for (const field of form.sections.flatMap(section => section.fields).filter(field => field.isActive)) {
    const answer = valueMap.get(field.id); const uploaded = files.filter(row => row.fieldId === field.id)
    if (field.isRequired && field.fieldTypeCode === 'UPLOAD') {
      const minimum = Math.max(1, field.attachmentConstraints?.minimumFileCount ?? 1)
      if (uploaded.length < minimum) return `${field.label} requires ${minimum} file(s).`
    } else if (field.isRequired && isEmpty(field, answer, uploaded)) return `${field.label} is required.`
    const text = answer?.textValue?.trim() ?? ''
    if (field.minimumLength && text && text.length < field.minimumLength) return `${field.label} must contain at least ${field.minimumLength} characters.`
    if (field.maximumLength && text.length > field.maximumLength) return `${field.label} cannot exceed ${field.maximumLength} characters.`
    if (field.fieldTypeCode === 'EMAIL' && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return `Enter a valid ${field.label.toLowerCase()}.`
    if (field.fieldTypeCode === 'PHONE' && text && !/^[+\d][\d\s()-]{6,20}$/.test(text)) return `Enter a valid ${field.label.toLowerCase()}.`
    for (const rule of field.validationRules) {
      if (rule.ruleType === 'PATTERN' && text && rule.textValue) {
        try { if (!new RegExp(rule.textValue).test(text)) return rule.errorMessage || `${field.label} is invalid.` } catch { return `The configured validation for ${field.label} is invalid.` }
      }
    }
  }
  return ''
}

function validateUpload(field: DynamicFormField, file: File, existing: PublicUploadedFile[]) {
  const rules = field.attachmentConstraints
  if (!rules) return ''
  if (existing.length >= Math.max(1, rules.maximumFileCount)) return `A maximum of ${rules.maximumFileCount} file(s) is allowed.`
  if (rules.maximumFileSizeBytes > 0 && file.size > rules.maximumFileSizeBytes) return `File size cannot exceed ${formatBytes(rules.maximumFileSizeBytes)}.`
  const extension = `.${file.name.split('.').pop()?.toLowerCase() ?? ''}`
  const extensions = rules.allowedExtensions.map(value => value.startsWith('.') ? value.toLowerCase() : `.${value.toLowerCase()}`)
  if (extensions.length && !extensions.includes(extension)) return `Allowed file types: ${extensions.join(', ')}.`
  if (rules.allowedMimeTypes.length && file.type && !rules.allowedMimeTypes.some(value => value.toLowerCase() === file.type.toLowerCase())) return 'The selected file type is not allowed.'
  const total = existing.reduce((sum, row) => sum + (row.fileSizeBytes ?? 0), 0) + file.size
  if (rules.maximumTotalSizeBytes && total > rules.maximumTotalSizeBytes) return `Combined file size cannot exceed ${formatBytes(rules.maximumTotalSizeBytes)}.`
  return ''
}

function requiresUploadMetadata(field: DynamicFormField) {
  const rules = field.attachmentConstraints
  return Boolean(rules?.requiresDocumentNumber || rules?.requiresIssueDate || rules?.requiresExpiryDate)
}

function validateUploadMetadata(field: DynamicFormField, metadata: PublicUploadMetadata) {
  const rules = field.attachmentConstraints
  if (!rules) return ''
  if (rules.requiresDocumentNumber && !metadata.documentNumber.trim()) return 'Credential / document number is required before uploading.'
  if (rules.requiresIssueDate && !metadata.issueDate) return 'Issue date is required before uploading.'
  if (rules.requiresExpiryDate && !metadata.expiryDate) return 'Expiry date is required before uploading.'
  if (metadata.issueDate && metadata.expiryDate && metadata.expiryDate < metadata.issueDate) return 'Expiry date cannot be before issue date.'
  return ''
}

function uploadAccept(field: DynamicFormField) {
  const rules = field.attachmentConstraints
  if (!rules) return undefined
  return [...rules.allowedExtensions.map(value => value.startsWith('.') ? value : `.${value}`), ...rules.allowedMimeTypes].join(',') || undefined
}

function uploadRuleSummary(field: DynamicFormField) {
  const rules = field.attachmentConstraints
  if (!rules) return 'Allowed types, size and file count are enforced by the configured secure attachment field.'
  const types = rules.allowedExtensions.length ? rules.allowedExtensions.join(', ') : 'configured file types'
  const size = rules.maximumFileSizeBytes > 0 ? `, up to ${formatBytes(rules.maximumFileSizeBytes)} each` : ''
  const minimum = rules.minimumFileCount > 0 ? `; minimum ${rules.minimumFileCount}` : ''
  return `${types}${size}${minimum}; maximum ${Math.max(1, rules.maximumFileCount)} file(s).`
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) ? 1 : 0)} MB`
}

function isEmpty(field: DynamicFormField, answer: PublicFormValue | undefined, files: PublicUploadedFile[]) {
  if (field.fieldTypeCode === 'UPLOAD') return files.length === 0
  if (field.fieldTypeCode === 'CHECKBOX') return !answer?.booleanValue
  if (field.fieldTypeCode === 'NUMBER') return answer?.decimalValue == null && answer?.integerValue == null
  if (field.fieldTypeCode === 'DATE') return !answer?.dateValue
  if (field.fieldTypeCode === 'DATETIME') return !answer?.dateTimeValue
  if (['SEARCH_SELECT', 'MULTI_SELECT'].includes(field.fieldTypeCode)) return field.lookupSourceCode ? !answer?.selectedOptionValues?.length : !answer?.selectedOptionIds?.length
  if (field.fieldTypeCode === 'RADIO') return !answer?.selectedOptionIds?.length
  return !answer?.textValue?.trim()
}
