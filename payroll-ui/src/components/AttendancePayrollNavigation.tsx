import { useEffect, useState } from 'react'
import { Button, Modal } from 'antd'
import { ArrowLeftOutlined, ArrowRightOutlined } from '@ant-design/icons'
import { PageHeaderPortal } from './layout/AppPageHeader'
import type { AttendancePayrollStep } from '../utils/payrollAttendanceNavigation'

export type AttendancePayrollNavigate = (step: AttendancePayrollStep, scope: { month: string; workLocationId: number; employeeIds?: number[] }) => void
type Props = { onNavigate?: AttendancePayrollNavigate; month: string; workLocationId: number; employeeIds?: number[]; hasUnsavedChanges: boolean; busy: boolean; canContinue: boolean; headerSlot?: string }

export default function AttendancePayrollNavigation(p: Props) {
  const [pendingStep, setPendingStep] = useState<AttendancePayrollStep | null>(null)
  const employeeScope = p.employeeIds?.join(',') || ''
  useEffect(() => { setPendingStep(null) }, [p.month, p.workLocationId, employeeScope])
  const go = (step: AttendancePayrollStep) => {
    if (p.busy || step === 'run' && !p.canContinue) return
    p.onNavigate?.(step, { month: p.month, workLocationId: p.workLocationId, ...(p.employeeIds ? { employeeIds: [...p.employeeIds] } : {}) })
    setPendingStep(null)
  }
  const choose = (step: AttendancePayrollStep) => {
    if (p.busy || step === 'run' && !p.canContinue) return
    if (p.hasUnsavedChanges) setPendingStep(step)
    else go(step)
  }
  if (!p.onNavigate) return null
  const buttons = <div className="attendance-payroll-navigation">
    <Button type="primary" className="attendance-back-payroll" data-testid="attendance-back-payroll" icon={<ArrowLeftOutlined />} disabled={p.busy} onClick={() => choose('employees')}>Back to payroll</Button>
    <Button className="attendance-next-payroll" data-testid="attendance-next-payroll" icon={<ArrowRightOutlined />} disabled={p.busy || !p.canContinue} onClick={() => choose('run')} title="Return to the payroll workspace to review readiness">Continue to payroll</Button>
  </div>
  return <>
    {p.headerSlot ? <PageHeaderPortal slot={p.headerSlot}>{buttons}</PageHeaderPortal> : buttons}
    <Modal title="Leave unsaved attendance edits?" open={pendingStep !== null} onCancel={() => setPendingStep(null)} onOk={() => { if (pendingStep) go(pendingStep) }}
      okText="Discard edits and continue" cancelText="Keep editing" okButtonProps={{ disabled: p.busy }} cancelButtonProps={{ disabled: p.busy }} closable={!p.busy} maskClosable={!p.busy}>
      <p>Your attendance edits have not been saved. Keep editing to review and apply them, or discard them to return to payroll.</p>
    </Modal>
  </>
}
