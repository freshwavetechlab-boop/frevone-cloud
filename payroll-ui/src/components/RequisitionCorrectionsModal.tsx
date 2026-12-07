import { useRef } from 'react'
import { Alert, Button, Form, Input, Modal, Tag } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import type { RequisitionCorrection } from '../utils/requisitionCorrections'

export default function RequisitionCorrectionsModal({ open, issues, readOnly, notice, getValue, onChange, onGoToField, onClose, afterClose }: {
  open: boolean; issues: RequisitionCorrection[]; readOnly: boolean
  notice?: string
  getValue: (field: string) => unknown; onChange: (field: string, value: string) => void
  onGoToField: (issue: RequisitionCorrection) => void; onClose: () => void; afterClose: () => void
}) {
  const firstInput = useRef<TextAreaRef | null>(null)
  const firstEditable = issues.find(issue => issue.section === 'popup' && issue.name[0] !== 'sourceParsedJson')
  const remaining = issues.filter(issue => issue.errors.length > 0).length
  return <Modal title={`Fields to correct (${remaining})`} open={open} width={720} destroyOnClose onCancel={onClose} afterClose={afterClose}
    afterOpenChange={visible => { if (visible) firstInput.current?.focus({ preventScroll: true }) }}
    footer={<Button type="primary" onClick={onClose}>Return to hiring request</Button>}>
    <p>Fix the fields below, then save the request again. Your text is not shortened automatically. The original uploaded document is retained.</p>
    {notice && <Alert type="warning" showIcon message={notice} />}
    {!issues.length && !notice && <Alert type="info" showIcon message="No field errors were found." />}
    {issues.map(issue => <section key={JSON.stringify(issue.name)} style={{ marginBottom: 16, padding: 12, border: '1px solid #e2e8f0', borderRadius: 8 }}>
      <strong>{issue.label}</strong>{!issue.errors.length && <Tag color="green" style={{ marginLeft: 8 }}>Corrected</Tag>}
      {issue.errors.map(error => <p key={error} style={{ margin: '6px 0', color: '#ad4e00' }}>{error}</p>)}
      {issue.section === 'popup' && issue.name[0] !== 'sourceParsedJson'
        ? <Form.Item label={`Correct ${issue.label}`} style={{ marginBottom: 0 }}><Input.TextArea ref={issue === firstEditable ? firstInput : undefined}
            aria-label={`Correct ${issue.label}`} aria-invalid={issue.errors.length > 0} disabled={readOnly} autoSize={{ minRows: 2, maxRows: 7 }}
            value={String(getValue(String(issue.name[0])) ?? '')} onChange={event => onChange(String(issue.name[0]), event.target.value)} /></Form.Item>
        : issue.section !== 'popup' ? <Button size="small" onClick={() => onGoToField(issue)}>Go to field</Button>
          : <p>These are stored parser details. Review the source document or upload a corrected source before retrying.</p>}
    </section>)}
  </Modal>
}
