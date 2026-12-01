import { useEffect, useRef, useState } from 'react'
import { PlusOutlined } from '@ant-design/icons'
import { Alert, Button, Form, Input, Modal } from 'antd'
import { useAuthSession } from './AuthGate'
import { getJsonResult, type ApiOptions } from '../services/apiClient'
import { saveAttachmentAttribute, saveAttachmentConfiguration } from '../services/attachmentService'
import type { AttachmentAttribute, AttachmentFieldConfiguration } from '../types/payroll'
import { defaultAttachmentAttribute, defaultAttachmentConfiguration } from '../utils/attachmentDefaults'
import { isSelectedClientUser } from '../utils/clientAccess'

type Props = { clientId: number; moduleCode: string; formCode: string; name: string; disabled?: boolean; onCreated: (row: AttachmentFieldConfiguration) => void }
const documentCode = (value: string) => value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
const newDocumentCode = async (name: string) => {
  const key = documentCode(name)
  if (key && key.length <= 80) return key
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.toLocaleLowerCase())))
  return `${key.slice(0, 60) || 'DOCUMENT'}_${Array.from(hash.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

export default function AttachmentConfigurationQuickAdd({ clientId, moduleCode, formCode, name, disabled, onCreated }: Props) {
  const session = useAuthSession()
  const identity = session?.originalUser || session?.user
  const canConfigure = session?.user.permissions.some(permission => ['settings.manage', 'attachment.config.manage'].includes(permission))
  const scope = (identity?.clientId || isSelectedClientUser(identity)) ? clientId : 0
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(''), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const inFlight = useRef(false), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const create = async () => {
    const label = draft.trim()
    if (!canConfigure || disabled || inFlight.current || !label || label.length > 180) return
    inFlight.current = true; setSaving(true); setError('')
    const options: ApiOptions = { toast: false, loader: false, ...(scope > 0 ? { headers: { 'X-Client-Id': String(scope) } } : {}) }
    try {
      // Recheck both catalogs before writing; a retry reuses any completed step.
      const [attributes, configurations] = await Promise.all([
        getJsonResult<AttachmentAttribute[]>(`/api/attachment-attributes?clientId=${scope}`, [], options),
        getJsonResult<AttachmentFieldConfiguration[]>(`/api/attachment-configurations?clientId=${scope}`, [], options),
      ])
      if (!alive.current) return
      if (!attributes.ok || !configurations.ok) throw new Error(attributes.error || configurations.error || 'Unable to check existing document configurations. Retry before creating one.')
      const key = documentCode(label)
      const matches = (value: string) => value.trim().toLocaleLowerCase() === label.toLocaleLowerCase() || Boolean(key && documentCode(value) === key)
      const matchingConfigurations = configurations.data.filter(row => row.isActive && (matches(row.fieldLabel) || matches(row.attributeName) || matches(row.attributeCode)))
      let configuration = matchingConfigurations.find(row => row.moduleCode === moduleCode && row.formCode === formCode) ?? matchingConfigurations[0]
      if (!configuration) {
        let attribute = attributes.data.find(row => row.isActive && (matches(row.attributeName) || matches(row.attributeCode)))
        if (!attribute) {
          const created = await saveAttachmentAttribute({ ...defaultAttachmentAttribute, clientId: scope, attributeName: label,
            attributeCode: await newDocumentCode(label) }, options)
          if (!created.ok || !created.data?.id) throw new Error(created.error || 'The document type could not be saved. Retry to check its current status.')
          attribute = created.data
        }
        const created = await saveAttachmentConfiguration({ ...defaultAttachmentConfiguration, clientId: scope, moduleCode, formCode,
          attachmentAttributeId: attribute.id, fieldKey: attribute.attributeCode, fieldLabel: label }, options)
        if (!created.ok || !created.data?.id) throw new Error(created.error || 'The attachment configuration could not be saved. Retry to check its current status.')
        configuration = created.data
      }
      if (!alive.current) return
      onCreated(configuration); setOpen(false)
    } catch (problem) { if (alive.current) setError(problem instanceof Error ? problem.message : 'Unable to create the attachment configuration.') }
    finally { inFlight.current = false; if (alive.current) setSaving(false) }
  }

  if (!canConfigure) return null
  return <>
    <Button style={{ marginTop: 8 }} icon={<PlusOutlined />} disabled={disabled} onClick={() => { setDraft(name); setError(''); setOpen(true) }}>Add attachment configuration</Button>
    <Modal title="Add attachment configuration" width={440} zIndex={1400} open={open} destroyOnClose okText="Create & select" confirmLoading={saving}
      okButtonProps={{ disabled: disabled || !draft.trim() }} maskClosable={!saving} closable={!saving} cancelButtonProps={{ disabled: saving }}
      onCancel={() => !saving && setOpen(false)} onOk={() => void create()}>
      {error && <Alert type="error" showIcon message={error} />}
      <Form layout="vertical"><Form.Item label="Name" required extra="Uses the default file limits and attachment rules from Settings.">
        <Input autoFocus maxLength={180} value={draft} disabled={saving} onChange={event => setDraft(event.target.value)} onPressEnter={() => void create()} />
      </Form.Item></Form>
    </Modal>
  </>
}
