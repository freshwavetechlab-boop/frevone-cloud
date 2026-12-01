import { useEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import { CheckCircleOutlined, ExclamationCircleOutlined, SyncOutlined } from '@ant-design/icons'
import type { BulkImportStatus } from '../services/settingsService'
import { employeeJobIsRunning, employeeJobTitle, readEmployeeImportJob, type EmployeeImportJob } from '../services/employeeImportJobs'
import BulkUploadProgressModal, { type BulkUploadState, type BulkUploadSummary } from './BulkUploadProgressModal'
import { PageHeaderPortal } from './layout/AppPageHeader'

export type TrackedEmployeeJob = {
  id: string
  clientId: number
  scope: string
  initial?: BulkImportStatus
  assignment?: { alreadyAssigned: number; blocked: { reason: string }[]; rosterTemplateId?: string; removeTestPayroll?: boolean }
  operation?: EmployeeImportJob['operation']
}

export type EmployeeImportLaunch = {
  open: boolean; title?: string; state: BulkUploadState; percent: number; summary: BulkUploadSummary
}

export default function EmployeeImportJobProgress({ tracked, launch, open, onClose, onShow, onFinished }: {
  tracked?: TrackedEmployeeJob; launch: EmployeeImportLaunch; open: boolean; onClose: () => void; onShow?: () => void; onFinished: (job: BulkImportStatus, cleanup: boolean) => void
}) {
  const [progress, setProgress] = useState<{ tracked: TrackedEmployeeJob; job?: EmployeeImportJob; message?: string; unavailable?: boolean }>()
  const current = progress?.tracked === tracked ? progress : undefined
  const job = current?.job ?? tracked?.initial
  const finished = useRef(onFinished)
  finished.current = onFinished

  useEffect(() => {
    if (!tracked) return
    const controller = new AbortController()
    let timer: number | undefined
    const complete = (current: BulkImportStatus) => finished.current(current, tracked.assignment?.removeTestPayroll === true ||
      ('kind' in current && current.kind === 'salary-template-assignment-cleanup'))
    const poll = async () => {
      const result = await readEmployeeImportJob(tracked.id, tracked.clientId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok && result.data?.jobId === tracked.id && (!result.data.clientId || result.data.clientId === tracked.clientId)) {
        const current = result.data
        setProgress({ tracked, job: current })
        if (!employeeJobIsRunning(current)) { complete(current); return }
      } else if ([401, 403, 404].includes(result.status) || result.ok) {
        setProgress({ tracked, message: 'Job details are unavailable for this account and client.', unavailable: true })
        return
      } else {
        setProgress(previous => ({ tracked, job: previous?.tracked === tracked ? previous.job : undefined, message: 'Reconnecting to job progress…' }))
      }
      timer = window.setTimeout(poll, result.ok ? 1200 : 5000)
    }
    if (tracked.initial && !employeeJobIsRunning(tracked.initial)) complete(tracked.initial)
    else void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [tracked])

  const state = !tracked ? launch.state : current?.unavailable ? 'error' : !job || employeeJobIsRunning(job) ? 'uploading' : job.state === 'Completed' ? 'success' : 'error'
  const percent = !tracked ? launch.percent : state === 'success' ? 100 : job?.totalRows ? Math.min(state === 'uploading' ? 99 : 100, Math.round(100 * job.completedRows / job.totalRows)) : 0
  const kind = tracked?.assignment?.removeTestPayroll ? 'salary-template-assignment-cleanup' :
    current?.job?.kind ?? (tracked?.assignment ? 'salary-template-assignment' : 'employee-import')
  const title = tracked ? employeeJobTitle({ kind, operation: current?.job?.operation ?? tracked.operation ?? 'upsert' }) : launch.title || 'Employee bulk upload'
  const assignment = tracked?.assignment
  return <>{tracked && onShow && <PageHeaderPortal slot="employees-page-controls"><Button data-testid="employee-background-import-progress" onClick={onShow}
    danger={state === 'error'} icon={state === 'uploading' ? <SyncOutlined spin /> : state === 'success' ? <CheckCircleOutlined /> : <ExclamationCircleOutlined />}
    title={`${title} · ${job?.completedRows ?? 0}/${job?.totalRows ?? 0} processed · ${job?.updated ?? 0} updated · ${job?.inserted ?? 0} added`}>
    {state === 'uploading' ? 'Uploading' : state === 'success' ? 'Upload complete' : 'Upload needs attention'} · {job?.completedRows ?? 0}/{job?.totalRows ?? 0} · {job?.updated ?? 0} updated{job?.inserted ? ` · ${job.inserted} added` : ''}
  </Button></PageHeaderPortal>}<BulkUploadProgressModal open={tracked ? open : launch.open} background={!!tracked} title={title} state={state} percent={percent} onClose={onClose}
    summary={!tracked ? launch.summary : current?.unavailable ? { totalRows: 0, errors: [current.message || 'Could not open job details.'] } : job ?? { totalRows: 0 }}
    stage={state === 'uploading' ? tracked ? current?.message || 'Track this job in Notifications.' : 'Submitting import…' : undefined}
    errorMessage={current?.unavailable ? 'Could not open job details' : tracked && state === 'error' ? 'Employee job needs attention' : undefined}
    successMessage={`${title} completed`} successDescription={kind === 'salary-template-assignment-cleanup' ? `${job?.updated ?? 0} employee${job?.updated === 1 ? '' : 's'} updated` : assignment
      ? `${job?.updated ?? 0} assigned · ${assignment.alreadyAssigned} already assigned · ${assignment.blocked.length} blocked`
      : job && 'kind' in job && job.kind === 'salary-template-assignment' ? `${job.updated} assigned` : undefined} /></>
}
