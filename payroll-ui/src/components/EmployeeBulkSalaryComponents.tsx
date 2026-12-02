import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Space, Tag } from 'antd'
import { ReloadOutlined, UploadOutlined } from '@ant-design/icons'
import { loadEmployeeSalaryInputsContext } from '../services/employeeSalaryInputsService'
import { buildEmployeeSalaryComponentsWorkbook, employeeSalaryComponentsModel, prepareEmployeeSalaryComponentsUpload, type EmployeeSalaryComponentsContext } from '../utils/employeeSalaryComponentsWorkbook'
import { downloadXlsx } from '../utils/xlsx'
import EmployeeSalaryColumnPicker from './EmployeeSalaryColumnPicker'
import FileDropZone from './FileDropZone'

export default function EmployeeBulkSalaryComponents({ clientId, clientName, onClose, onPrepared }: {
  clientId: number; clientName: string; onClose: () => void; onPrepared: (file: File, unchangedRows: number) => Promise<void>
}) {
  const [context, setContext] = useState<EmployeeSalaryComponentsContext>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [unchangedRows, setUnchangedRows] = useState<number>()
  const [file, setFile] = useState<File>()
  const pending = useRef(false), generation = useRef(0)
  const run = async (action?: (current: EmployeeSalaryComponentsContext) => void | Promise<void>) => {
    if (pending.current) return
    pending.current = true
    const token = generation.current
    setBusy(true); setError('')
    try {
      const current = await loadEmployeeSalaryInputsContext(clientId)
      if (token !== generation.current) return
      employeeSalaryComponentsModel(current)
      setContext(current)
      await action?.(current)
    } catch (failure) {
      if (token === generation.current) setError(failure instanceof Error ? failure.message : 'Salary inputs could not be loaded.')
    } finally {
      if (token === generation.current) { pending.current = false; setBusy(false) }
    }
  }
  useEffect(() => {
    generation.current++; pending.current = false
    void run()
    return () => { generation.current++; pending.current = false }
  }, [clientId]) // eslint-disable-line react-hooks/exhaustive-deps
  const model = context ? employeeSalaryComponentsModel(context) : undefined
  const missing = model ? model.employees.length - model.assignments.size : 0
  const review = () => {
    if (!file) return
    const token = generation.current
    setUnchangedRows(undefined)
    void run(async current => {
      const prepared = await prepareEmployeeSalaryComponentsUpload(file, current)
      if (token !== generation.current || current.clientId !== clientId) return
      if (prepared.file) await onPrepared(prepared.file, prepared.unchangedRows)
      else setUnchangedRows(prepared.unchangedRows)
    })
  }
  return <Modal open title={`Bulk salary components · ${clientName}`} width={700} onCancel={onClose}
    closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<Space wrap>
      <Button onClick={onClose} disabled={busy}>Close</Button>
      <Button type="primary" icon={<UploadOutlined />} loading={busy} disabled={!file?.name.toLowerCase().endsWith('.xlsx') || !model?.columns.length} onClick={review}>Review salary updates</Button>
    </Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <p>Download existing employees, fill their salary amounts and upload the same Excel. Only zero-default inputs are included; template and location formulas calculate automatically.</p>
      {model && <Tag>{model.employees.length} employees</Tag>}
      {model?.columns.length ? <EmployeeSalaryColumnPicker scope={`${clientId}:components`} columns={model.columns} busy={busy}
        disabled={!model.employees.length} downloadLabel="Download salary components"
        onDownload={ids => void run(current => downloadXlsx('employee-salary-components.xlsx', buildEmployeeSalaryComponentsWorkbook(current, ids)))} /> : null}
      {!!missing && <Alert type="warning" showIcon message={`${missing} employees do not have an active salary template. Their salary cells stay blank; assign a template before filling their amounts.`} />}
      {model && !model.columns.length && <Alert type="info" showIcon message="No zero-default salary inputs found in assigned templates. Formula components do not need employee amounts." />}
      <div inert={busy}><FileDropZone accept=".xlsx" title="Upload completed salary components" hint="Use the downloaded Excel. Blank keeps current amount; 0 sets it to zero." fileName={file?.name}
        onFile={selected => { setFile(selected); setUnchangedRows(undefined); setError(selected.name.toLowerCase().endsWith('.xlsx') ? '' : 'Upload the downloaded .xlsx workbook.') }} /></div>
      {unchangedRows !== undefined && <Alert type="info" showIcon message="0 salary changes to import"
        description={`${unchangedRows} unchanged employee ${unchangedRows === 1 ? 'row' : 'rows'}. Enter the new amounts in Excel and upload again.`} />}
      <small>Edited amounts apply to Basic Pay and recur in payroll.</small>
      {error && <Alert type="error" showIcon message={error} action={<Button size="small" icon={<ReloadOutlined />} disabled={busy} onClick={() => void run()}>Retry</Button>} />}
    </Space>
  </Modal>
}
