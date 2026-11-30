import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Tag } from 'antd'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import WorkflowTasks, { type WorkflowTaskActionReceipt } from './WorkflowTasks'
import { getJsonResult } from '../services/apiClient'
import { workflowPayloadId, type WorkflowScopeRow } from '../utils/workflowTaskScope'

/** Resolves only existing native resource links; an unresolvable global task stays out of client scope. */
function recruitmentTaskOwnerResolver(clientId: number) {
  const reads = new Map<string, Promise<Array<{ id: number; clientId: number }>>>()
  const listOwner = async (path: string, id: number) => {
    if (!reads.has(path)) reads.set(path, getJsonResult<Array<{ id: number; clientId: number }>>(path, [], { loader: false, toast: false }).then(result => result.ok ? result.data : []))
    return (await reads.get(path))?.find(row => row.id === id)?.clientId || null
  }
  return async (task: WorkflowScopeRow): Promise<number | null> => {
    if (task.resourceType === 'RecruitmentJobDescription') {
      const result = await getJsonResult<{ clientId: number } | null>(`/api/workflows/tasks/${task.id}/recruitment-job-description`, null, { loader: false, toast: false })
      return result.ok ? result.data?.clientId || null : null
    }
    const caseId = workflowPayloadId(task, 'hiringCaseId')
    if (caseId) {
      const result = await getJsonResult<{ clientId: number } | null>(`/api/recruitment/hiring-cases/${caseId}`, null, { loader: false, toast: false })
      return result.ok ? result.data?.clientId || null : null
    }
    const requisitionId = workflowPayloadId(task, 'requisitionId') || (['RecruitmentRequisition', 'RecruitmentBudget'].includes(task.resourceType) ? Number(task.resourceId) : 0)
    if (Number.isSafeInteger(requisitionId) && Number(requisitionId) > 0) return listOwner(`/api/recruitment/requisitions?clientId=${clientId}`, Number(requisitionId))
    const applicationId = workflowPayloadId(task, 'applicationId')
    if (applicationId) return listOwner(`/api/recruitment/applications?clientId=${clientId}`, applicationId)
    if (task.resourceType === 'RecruitmentInterview' && /^\d+$/.test(task.resourceId)) return listOwner('/api/recruitment/interviews', Number(task.resourceId))
    return null
  }
}

export default function RecruitmentAgenticApprovals({ clientId }: { clientId: number }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [allAssigned, setAllAssigned] = useState(false), [unscopedCount, setUnscopedCount] = useState(0)
  const previousClient = useRef(clientId)
  const task = useRecruitmentAgenticTask({ id: 'approvals', clientId, ready: clientId > 0,
    run: () => { setAllAssigned(false); setUnscopedCount(0); setOpen(true) },
  })
  useEffect(() => {
    if (previousClient.current !== clientId || !task.active) { setOpen(false); setAllAssigned(false); setUnscopedCount(0) }
    previousClient.current = clientId
  }, [clientId, task.active])
  const resolveOwner = useMemo(() => recruitmentTaskOwnerResolver(clientId), [clientId])
  const countUnscoped = useCallback((count: number) => setUnscopedCount(count), [])
  const close = () => { if (!busy) { setOpen(false); task.cancel() } }
  const recorded = (receipt: WorkflowTaskActionReceipt) => {
    setOpen(false)
    task.complete(`Assigned approval task ${receipt.action.toLowerCase()}. Other workflow stages may still be pending.`, undefined, { suggestNext: false })
  }
  return <Drawer open={open} width="min(1200px,100vw)" title="Recruitment workflow approvals" closable={!busy} maskClosable={false} onClose={close}
    footer={<Space wrap><Tag color={allAssigned ? 'orange' : 'purple'}>{allAssigned ? 'All recruitment approvals assigned to me · all clients' : `Client #${clientId} · assigned approvals`}</Tag><Button disabled={busy} onClick={close}>Return to agent</Button></Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Alert type="info" showIcon message={allAssigned ? 'All recruitment approvals assigned to you' : 'Recruitment approvals for the selected client'} description="Review the existing task evidence and choose Approve, Reject or Send back. The same task APIs and assigned-approver checks apply; approving one stage does not imply that the entire workflow is complete." />
      {!allAssigned && unscopedCount > 0 && <Alert type="warning" showIcon message={`${unscopedCount} assigned recruitment task(s) have no confirmed client in the available records.`} description="They are excluded from this client's list. You may explicitly open all recruitment approvals assigned to you to review their native evidence." action={<Button disabled={busy} onClick={() => setAllAssigned(true)}>All approvals assigned to me</Button>} />}
      {allAssigned && <Button disabled={busy} onClick={() => setAllAssigned(false)}>Back to selected client</Button>}
      <WorkflowTasks key={`${clientId}:${allAssigned}`} clientId={allAssigned ? undefined : clientId} recruitmentOnly resolveTaskClient={resolveOwner}
        onUnscopedCountChange={countUnscoped} onActionRecorded={recorded} onBusyChange={setBusy} />
    </Space>
  </Drawer>
}
