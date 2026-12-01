import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Badge, Button, Empty, List, Popover, Progress, Space, Spin, Tag, Typography } from 'antd'
import { BellOutlined, ReloadOutlined } from '@ant-design/icons'
import { getJsonResult } from '../services/apiClient'
import { useAuthSession } from './AuthGate'
import type { RecruitmentInterview } from '../types/payroll'
import { getAttendanceGaps } from '../services/attendanceIntegrationService'
import { dismissExcelPayslipMailJob, getExcelPayslipMailJobs, type ExcelPayslipMailJob } from '../services/excelPayslipService'
import { getRecruitmentMomPings } from '../services/recruitmentCaseService'
import { isUnrestrictedClientAdmin } from '../utils/clientAccess'
import { dismissOfferMailJob, getOfferMailJobs, validOfferMailJobs, type OfferMailJob } from '../services/recruitmentOfferMailService'
import type { BulkMailJob } from './BulkMailProgress'
import { dismissEmployeeImportJob, employeeJobIsRunning, employeeJobTitle, listEmployeeImportJobs, type EmployeeImportJob } from '../services/employeeImportJobs'
import { notifyEmployeeMasterSaved, onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { employeeEmailReminderKey, getEmployeeEmailReminders, type EmployeeEmailReminderPage } from '../services/employeeEmailReminders'
import { canReadIncomingMailNotices, emptyIncomingMailNotices, getIncomingMailNotices, incomingMailNoticeScope, type IncomingMailNotice, type IncomingMailNoticePage } from '../services/incomingMailNotifications'
import IncomingMailNotificationViewer from './IncomingMailNotificationViewer'

type ActionItem = { key: string; title: string; detail: string; route: string; mailJob?: ExcelPayslipMailJob; offerJob?: OfferMailJob; employeeJob?: EmployeeImportJob; incomingMail?: IncomingMailNotice }
type PendingTask = { id: number; stageName: string; resourceType: string; resourceId: string }
type EmailReminderFeed = EmployeeEmailReminderPage & { scope: string }
const emptyEmailReminders = (scope: string): EmailReminderFeed => ({ scope, items: [], total: 0, offset: 0, limit: 100 })

// Add future action providers here using authorized, recipient-scoped APIs.
// Tasks disappear when completed. Mail jobs retain their outcome until the sender dismisses them.
export default function ActionNotifications() {
  const session = useAuthSession()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<ActionItem[]>([])
  const [jobFeed, setJobFeed] = useState<{ scope: string; items: ExcelPayslipMailJob[] }>({ scope: '', items: [] })
  const [offerFeed, setOfferFeed] = useState<{ scope: string; items: OfferMailJob[] }>({ scope: '', items: [] })
  const [employeeFeed, setEmployeeFeed] = useState<{ scope: string; items: EmployeeImportJob[] }>({ scope: '', items: [] })
  const lastEmployeeFeed = useRef(employeeFeed)
  const [emailReminders, setEmailReminders] = useState<EmailReminderFeed>(() => emptyEmailReminders(''))
  const lastEmailReminders = useRef(emailReminders)
  const [loadingMoreEmails, setLoadingMoreEmails] = useState(false)
  const [incomingFeed, setIncomingFeed] = useState<IncomingMailNoticePage & { scope: string }>({ ...emptyIncomingMailNotices(), scope: '' })
  const [incomingSelection, setIncomingSelection] = useState<{ scope: string; notice: IncomingMailNotice } | null>(null)
  const [loadingMoreIncoming, setLoadingMoreIncoming] = useState(false)
  const incomingPageRequest = useRef(false)
  const lastIncomingFeed = useRef(incomingFeed)
  const emailPageRequest = useRef(false)
  const [dismissing, setDismissing] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  const canSeeMailJobs = isUnrestrictedClientAdmin(session?.user) && Boolean(session?.user.permissions.some(permission => ['payroll.run', 'payroll.approve', 'payroll.payments'].includes(permission)))
  const canSeeOfferJobs = Boolean(session?.user.permissions.some(permission => ['recruitment.offer.issue', 'recruitment.manage', 'settings.manage'].includes(permission)))
  const jobScope = `${session?.user.id}:${session?.user.clientId || ''}:${canSeeMailJobs}`
  const currentJobScope = useRef(jobScope)
  currentJobScope.current = jobScope
  const offerScope = `${jobScope}:${canSeeOfferJobs}:${session?.user.clientAccessMode}:${session?.user.assignedClientIds?.join(',')}:${session?.user.recruitmentScopeMode}:${session?.user.recruitmentLocationIds?.join(',')}`
  const currentOfferScope = useRef(offerScope)
  currentOfferScope.current = offerScope
  const canSeeEmployeeJobs = Boolean(session?.user.permissions.includes('employees.manage'))
  const employeeScope = `${session?.user.id}:${session?.user.clientId}:${session?.user.clientAccessMode}:${session?.user.assignedClientIds?.join(',')}:${canSeeEmployeeJobs}`
  const currentEmployeeScope = useRef(employeeScope)
  currentEmployeeScope.current = employeeScope
  const canSeeIncoming = canReadIncomingMailNotices(session?.user)
  const incomingScope = incomingMailNoticeScope(session?.user)
  const currentIncomingScope = useRef(incomingScope)
  currentIncomingScope.current = incomingScope
  const employeeGeneration = useRef(0)
  const refreshEmployeeJobs = useCallback(async () => {
    const attempt = ++employeeGeneration.current
    const result = canSeeEmployeeJobs ? await listEmployeeImportJobs() : null
    if (attempt !== employeeGeneration.current || currentEmployeeScope.current !== employeeScope) return result
    const received = result?.data?.items
    if (result?.ok && Array.isArray(received)) {
      const previous = lastEmployeeFeed.current
      lastEmployeeFeed.current = { scope: employeeScope, items: received }
      setEmployeeFeed(lastEmployeeFeed.current)
      if (previous.scope === employeeScope) {
        const previousStates = new Map(previous.items.map(job => [job.jobId, job.state]))
        const changedClients = new Map<number, boolean>()
        for (const job of received) {
          if (employeeJobIsRunning(job) || previousStates.get(job.jobId) === job.state || !(job.updated || job.inserted || job.state === 'Failed')) continue
          const cleanup = job.kind === 'salary-template-assignment-cleanup' && job.state === 'Completed' && job.updated > 0
          changedClients.set(job.clientId, cleanup || changedClients.get(job.clientId) === true)
        }
        changedClients.forEach((cleanup, clientId) => notifyEmployeeMasterSaved(clientId, cleanup))
      }
    } else if (!canSeeEmployeeJobs || result?.status === 403 || result?.status === 401) {
      lastEmployeeFeed.current = { scope: '', items: [] }
      setEmployeeFeed(lastEmployeeFeed.current)
    }
    return result
  }, [canSeeEmployeeJobs, employeeScope])
  const refresh = useCallback(async () => {
    const attempt = ++generation.current
    emailPageRequest.current = false
    setLoadingMoreEmails(false)
    incomingPageRequest.current = false
    setLoadingMoreIncoming(false)
    if (!session) { setItems([]); setJobFeed({ scope: jobScope, items: [] }); setOfferFeed({ scope: offerScope, items: [] }); lastEmailReminders.current = emptyEmailReminders(employeeScope); setEmailReminders(lastEmailReminders.current); setLoading(false); return }
    setLoading(true)
    const canConfigure = session.user.permissions.some(p => ['settings.manage', 'client.settings.manage', 'attendance.manage', 'workflow.manage', 'employees.manage'].includes(p))
    const emailPages = lastEmailReminders.current.scope === employeeScope ? Math.max(1, Math.ceil(lastEmailReminders.current.items.length / 100)) : 1
    const incomingPages = lastIncomingFeed.current.scope === incomingScope ? Math.max(1, Math.ceil(lastIncomingFeed.current.items.length / 20)) : 1
    const [tasks, interviews, configuration, mailJobs, momPings, offerJobs, employeeJobs, reminderPages, incomingResults] = await Promise.all([
      getJsonResult<PendingTask[]>('/api/workflows/tasks/pending', [], { loader: false, toast: false }),
      getJsonResult<RecruitmentInterview[]>('/api/recruitment/interviews', [], { loader: false, toast: false }),
      canConfigure ? getAttendanceGaps(session.user.clientId || undefined) : Promise.resolve(null),
      canSeeMailJobs ? getExcelPayslipMailJobs() : Promise.resolve(null),
      getRecruitmentMomPings(),
      canSeeOfferJobs ? getOfferMailJobs() : Promise.resolve(null),
      refreshEmployeeJobs(),
      canSeeEmployeeJobs ? Promise.all(Array.from({ length: emailPages }, (_, page) => getEmployeeEmailReminders(page * 100))) : Promise.resolve(null),
      canSeeIncoming ? Promise.all(Array.from({ length: incomingPages }, (_, page) => getIncomingMailNotices(page * 20))) : Promise.resolve(null),
    ])
    if (attempt !== generation.current || currentEmployeeScope.current !== employeeScope || currentIncomingScope.current !== incomingScope) return
    const next: ActionItem[] = (tasks.data || []).map(task => ({ key: `approval:${task.id}`, title: task.stageName || 'Approval required', detail: `${task.resourceType} · ${task.resourceId}`, route: '/tasks' }))
    for (const ping of momPings.data || []) next.push({ key: `mom-ping:${ping.id}`, title: ping.title, detail: ping.detail, route: ping.route })
    const gaps = (configuration?.data || []).filter(gap => (!session.user.clientId || gap.clientId === session.user.clientId) && gap.requiredPermissions?.some(p => session.user.permissions.includes(p)))
    if (gaps.length) {
      const clients = new Set(gaps.map(gap => gap.clientId)).size
      next.push({ key: 'attendance:setup', title: 'Attendance setup needs attention', detail: clients === 1 ? `${gaps[0].clientName} · ${gaps.length} missing settings` : `${clients} clients · ${gaps.length} missing settings`, route: gaps[0].route })
    }
    for (const interview of interviews?.data || []) {
      if (interview.isCurrentUserFeedbackPending)
        next.push({ key: `feedback:${interview.id}`, title: 'Your panel feedback is pending', detail: `${interview.candidateName} · ${interview.positionTitle}`, route: `/recruitment/interviews?feedbackInterviewId=${interview.id}` })
      else if (interview.canRecordDecision)
        next.push({ key: `decision:${interview.id}`, title: 'Panel feedback complete — record decision', detail: `${interview.candidateName} · ${interview.positionTitle}`, route: `/recruitment/interviews?decisionInterviewId=${interview.id}` })
    }
    setItems(next)
    const receivedJobs = mailJobs?.data?.items
    const jobsValid = Boolean(mailJobs?.ok && validMailJobs(receivedJobs))
    if (jobsValid) setJobFeed({ scope: jobScope, items: receivedJobs! })
    else if (!canSeeMailJobs) setJobFeed({ scope: jobScope, items: [] })
    const offersValid = Boolean(offerJobs?.ok && validOfferMailJobs(offerJobs.data.items))
    if (offersValid) setOfferFeed({ scope: offerScope, items: offerJobs!.data.items })
    else if (!canSeeOfferJobs || offerJobs?.status === 403) setOfferFeed({ scope: offerScope, items: [] })
    const receivedEmployees = employeeJobs?.data?.items
    const employeeJobsValid = employeeJobs?.ok && Array.isArray(receivedEmployees)
    const firstReminderPage = reminderPages?.[0]
    const mergedReminders = reminderPages?.flatMap(page => page.data.items) ?? []
    const remindersValid = Boolean(firstReminderPage?.ok && reminderPages?.every(page => page.ok && page.data.total === firstReminderPage.data.total)
      && new Set(mergedReminders.map(employeeEmailReminderKey)).size === mergedReminders.length)
    // A changing result set or failed later page falls back to the fresh first page.
    // Never retain reminders from a failed request or an earlier access scope.
    lastEmailReminders.current = firstReminderPage?.ok
      ? { ...firstReminderPage.data, scope: employeeScope, items: remindersValid ? mergedReminders : firstReminderPage.data.items }
      : emptyEmailReminders(employeeScope)
    setEmailReminders(lastEmailReminders.current)
    const firstIncomingPage = incomingResults?.[0]
    const mergedIncoming = incomingResults?.flatMap(page => page.data.items) ?? []
    const incomingValid = Boolean(firstIncomingPage?.ok && incomingResults?.every(page => page.ok && page.data.total === firstIncomingPage.data.total)
      && new Set(mergedIncoming.map(item => item.id)).size === mergedIncoming.length)
    lastIncomingFeed.current = firstIncomingPage?.ok
      ? { ...firstIncomingPage.data, scope: incomingScope, items: incomingValid ? mergedIncoming : firstIncomingPage.data.items }
      : { ...emptyIncomingMailNotices(), scope: incomingScope }
    setIncomingFeed(lastIncomingFeed.current)
    setError(!tasks.ok || !momPings.ok || (interviews && !interviews.ok) || (configuration && !configuration.ok) || (mailJobs && !jobsValid) || (offerJobs && !offersValid) || (employeeJobs && !employeeJobsValid) || (reminderPages && !remindersValid) || (incomingResults && !incomingValid) ? 'Some notifications could not be refreshed. Retry to see the latest progress.' : '')
    setLoading(false)
  }, [session?.user.id, session?.user.clientId, session?.user.permissions.join('|'), offerScope, employeeScope, incomingScope, canSeeIncoming, refreshEmployeeJobs])

  const visibleEmailReminders = canSeeEmployeeJobs && emailReminders.scope === employeeScope ? emailReminders : emptyEmailReminders(employeeScope)
  const visibleIncoming = canSeeIncoming && incomingFeed.scope === incomingScope ? incomingFeed : emptyIncomingMailNotices()
  const employeeNotifications: ActionItem[] = [...(canSeeEmployeeJobs && employeeFeed.scope === employeeScope ? employeeFeed.items : [])]
    .sort((a, b) => Number(employeeJobIsRunning(b)) - Number(employeeJobIsRunning(a)) || (Date.parse(b.createdAtUtc || '') || 0) - (Date.parse(a.createdAtUtc || '') || 0))
    .map(job => ({ key: `employee-import:${job.jobId}`, title: employeeJobTitle(job),
      detail: `${job.clientName} · ${job.state} · ${job.completedRows}/${job.totalRows} processed · ${job.updated} updated · ${job.inserted} added`,
      route: `/employees/master?clientId=${job.clientId}&importJobId=${encodeURIComponent(job.jobId)}`, employeeJob: job }))
  const activeEmployeeJob = employeeNotifications.some(item => item.employeeJob && employeeJobIsRunning(item.employeeJob))
  useEffect(() => {
    if (!activeEmployeeJob) return
    const timer = window.setInterval(() => { if (!document.hidden) void refreshEmployeeJobs() }, 3000)
    return () => window.clearInterval(timer)
  }, [activeEmployeeJob, refreshEmployeeJobs])
  const notifications: ActionItem[] = [...employeeNotifications, ...visibleIncoming.items.map(notice => ({
    key: `incoming-mail:${notice.id}`, title: 'Incoming email', detail: `${notice.fromName || notice.fromAddress} · ${notice.subject || '(No subject)'}`,
    route: '', incomingMail: notice,
  })), ...visibleEmailReminders.items.map(reminder => ({
    key: `employee-email:${employeeEmailReminderKey(reminder)}`, title: reminder.emailIssue === 'Missing' ? 'Email missing — please update email' : 'Email invalid — please update email',
    detail: `${reminder.employeeName || 'Employee'} · ${reminder.employeeCode || `#${reminder.employeeId}`} · ${reminder.clientName || `Client #${reminder.clientId}`}`,
    route: `/employees/master?clientId=${reminder.clientId}&employeeId=${reminder.employeeId}&edit=0001`,
  })), ...items, ...(canSeeMailJobs && jobFeed.scope === jobScope ? jobFeed.items : [])
    .filter(job => !job.dismissedAtUtc && (!session?.user.clientId || job.clientId === session.user.clientId))
    .map(job => ({ key: `excel-mail:${job.id}`, title: job.status === 'Completed' ? 'Excel payslip email complete' : job.status === 'Needs attention' ? 'Excel payslip email needs attention' : 'Excel payslip email in progress', detail: `${job.clientName} · ${job.month}`, route: `/reports/payroll-reports?report=excel-payslips&clientId=${job.clientId}&batchId=${encodeURIComponent(job.batchId)}&mailJobId=${encodeURIComponent(job.id)}`, mailJob: job })),
    ...(canSeeOfferJobs && offerFeed.scope === offerScope ? offerFeed.items : []).filter(job => !job.dismissedAtUtc).map(job => ({ key: `offer-mail:${job.id}`, title: job.status === 'Completed' ? 'Offer email complete' : job.status === 'Needs attention' ? 'Offer email needs attention' : 'Offer email in progress', detail: `${job.clientName} · ${job.total} offer letters`, route: `/recruitment/offers-and-pre-onboarding?clientId=${job.clientId}&mailJobId=${encodeURIComponent(job.id)}`, offerJob: job }))]
  const notificationCount = notifications.length + Math.max(0, visibleEmailReminders.total - visibleEmailReminders.items.length) + Math.max(0, visibleIncoming.total - visibleIncoming.items.length)

  const loadMoreIncoming = async () => {
    if (!canSeeIncoming || loading || incomingPageRequest.current || visibleIncoming.items.length >= visibleIncoming.total) return
    const requestedScope = incomingScope, attempt = generation.current, previous = visibleIncoming
    incomingPageRequest.current = true; setLoadingMoreIncoming(true)
    const result = await getIncomingMailNotices(previous.items.length)
    if (attempt !== generation.current || currentIncomingScope.current !== requestedScope) return
    incomingPageRequest.current = false; setLoadingMoreIncoming(false)
    if (!result.ok) { lastIncomingFeed.current = { ...emptyIncomingMailNotices(), scope: requestedScope }; setIncomingFeed(lastIncomingFeed.current); setError(result.error || 'Incoming email notifications could not be refreshed.'); return }
    const ids = new Set(previous.items.map(item => item.id))
    if (result.data.total !== previous.total || result.data.items.some(item => ids.has(item.id))) { void refresh(); return }
    lastIncomingFeed.current = { ...previous, scope: requestedScope, items: [...previous.items, ...result.data.items] }
    setIncomingFeed(lastIncomingFeed.current)
  }

  const loadMoreEmailReminders = async () => {
    if (!canSeeEmployeeJobs || loading || emailPageRequest.current || visibleEmailReminders.items.length >= visibleEmailReminders.total) return
    const requestedScope = employeeScope, attempt = generation.current, previous = visibleEmailReminders
    emailPageRequest.current = true
    setLoadingMoreEmails(true)
    const result = await getEmployeeEmailReminders(previous.items.length)
    if (attempt !== generation.current || currentEmployeeScope.current !== requestedScope) return
    emailPageRequest.current = false
    setLoadingMoreEmails(false)
    if (!result.ok) {
      lastEmailReminders.current = emptyEmailReminders(requestedScope)
      setEmailReminders(lastEmailReminders.current)
      setError(result.error || 'Email reminders could not be refreshed.')
      return
    }
    const keys = new Set(previous.items.map(employeeEmailReminderKey))
    if (result.data.total !== previous.total || result.data.items.some(item => keys.has(employeeEmailReminderKey(item)))) { void refresh(); return }
    lastEmailReminders.current = { ...previous, items: [...previous.items, ...result.data.items] }
    setEmailReminders(lastEmailReminders.current)
  }

  const dismissJob = async (job: ExcelPayslipMailJob) => {
    if (!canSeeMailJobs || !job.isComplete || dismissing) return
    const requestedScope = jobScope
    setDismissing(job.id)
    const result = await dismissExcelPayslipMailJob(job.clientId, job.batchId, job.id)
    setDismissing(current => current === job.id ? '' : current)
    if (currentJobScope.current !== requestedScope) return
    if (result.ok && result.data?.ok === true) {
      setJobFeed(current => current.scope === requestedScope ? { ...current, items: current.items.filter(item => item.id !== job.id) } : current)
      window.dispatchEvent(new Event('hrms:actions-changed'))
    } else setError(result.error || 'Unable to dismiss this mail notification. Retry after refreshing its status.')
  }
  const dismissOfferJob = async (job: OfferMailJob) => {
    if (!canSeeOfferJobs || !job.isComplete || dismissing) return
    const requestedScope = offerScope
    setDismissing(job.id)
    const result = await dismissOfferMailJob(job.clientId, job.id)
    setDismissing('')
    if (currentOfferScope.current !== requestedScope) return
    if (result.ok && result.data.ok) { setOfferFeed(current => ({ ...current, items: current.items.filter(item => item.id !== job.id) })); window.dispatchEvent(new Event('hrms:actions-changed')) }
    else setError(result.error || 'Unable to dismiss the offer email notification.')
  }
  const dismissEmployeeJob = async (job: EmployeeImportJob) => {
    if (!canSeeEmployeeJobs || employeeJobIsRunning(job) || dismissing) return
    setDismissing(job.jobId)
    const result = await dismissEmployeeImportJob(job.jobId, job.clientId)
    setDismissing('')
    if (currentEmployeeScope.current !== employeeScope) return
    if (result.ok && result.data.ok) {
      setEmployeeFeed(current => ({ ...current, items: current.items.filter(item => item.jobId !== job.jobId) }))
      window.dispatchEvent(new Event('hrms:actions-changed'))
    } else setError(result.error || 'Unable to dismiss the employee job notification.')
  }

  useEffect(() => {
    void refresh()
    const tick = () => { if (!document.hidden) void refresh() }
    const timer = window.setInterval(tick, 30000)
    window.addEventListener('focus', tick)
    window.addEventListener('hrms:actions-changed', tick)
    const stopEmployeeRefresh = onEmployeeMasterSaved(0, tick)
    return () => { generation.current++; stopEmployeeRefresh(); window.clearInterval(timer); window.removeEventListener('focus', tick); window.removeEventListener('hrms:actions-changed', tick) }
  }, [refresh])

  return <><Popover trigger="click" placement="bottomRight" open={open} onOpenChange={value => { setOpen(value); if (value) void refresh() }} title={<Space><span>Notifications</span><Button size="small" type="text" aria-label="Refresh pending actions" icon={<ReloadOutlined />} onClick={() => void refresh()} /></Space>} content={
    <div style={{ width: 'min(400px, 80vw)', maxHeight: '65vh', overflowY: 'auto' }}>
      {error && <Alert type="warning" showIcon message={error} />}
      {loading && !notifications.length ? <Spin /> : <List dataSource={notifications} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No notifications" /> }} renderItem={item => <List.Item style={{ display: 'block' }}>
        <Button type="text" style={{ height: 'auto', width: '100%', whiteSpace: 'normal', textAlign: 'left', display: 'block', overflowWrap: 'anywhere' }} onClick={() => { setOpen(false); if (item.incomingMail) setIncomingSelection({ scope: incomingScope, notice: item.incomingMail }); else navigate(item.route) }}>
          <Typography.Text strong>{item.title}</Typography.Text><br /><Typography.Text type="secondary">{item.detail}</Typography.Text>
          {item.mailJob && <MailJobProgress job={item.mailJob} />}
          {item.offerJob && <MailJobProgress job={item.offerJob} documentLabel="letters" />}
          {item.employeeJob && employeeJobIsRunning(item.employeeJob) && <Progress size="small" showInfo={false} percent={item.employeeJob.totalRows ? Math.round(item.employeeJob.completedRows * 100 / item.employeeJob.totalRows) : 0} />}
        </Button>
        {item.mailJob?.isComplete && <Button type="link" size="small" loading={dismissing === item.mailJob.id} disabled={Boolean(dismissing)} aria-label={`Dismiss ${item.mailJob.month} Excel payslip email notification`} onClick={() => void dismissJob(item.mailJob!)}>Dismiss</Button>}
        {item.offerJob?.isComplete && <Button type="link" size="small" loading={dismissing === item.offerJob.id} disabled={Boolean(dismissing)} aria-label="Dismiss offer email notification" onClick={() => void dismissOfferJob(item.offerJob!)}>Dismiss</Button>}
        {item.employeeJob && !employeeJobIsRunning(item.employeeJob) && <Button type="link" size="small" loading={dismissing === item.employeeJob.jobId} disabled={Boolean(dismissing)} aria-label={`Dismiss ${item.title} notification`} onClick={() => void dismissEmployeeJob(item.employeeJob!)}>Dismiss</Button>}
      </List.Item>} />}
      {visibleIncoming.total > 0 && <div style={{ paddingTop: 8 }}>
        <Typography.Text type="secondary">Unread incoming mail · {visibleIncoming.items.length} of {visibleIncoming.total}</Typography.Text>
        {visibleIncoming.items.length < visibleIncoming.total && <Button data-testid="load-more-incoming-mail" type="link" loading={loadingMoreIncoming} disabled={loading || loadingMoreIncoming} onClick={() => void loadMoreIncoming()}>Load more incoming mail</Button>}
      </div>}
      {visibleEmailReminders.total > 0 && <div style={{ paddingTop: 8 }}>
        <Typography.Text type="secondary">Email reminders · {visibleEmailReminders.items.length} of {visibleEmailReminders.total}</Typography.Text>
        {visibleEmailReminders.items.length < visibleEmailReminders.total && <Button data-testid="load-more-email-reminders" type="link" loading={loadingMoreEmails} disabled={loading || loadingMoreEmails} onClick={() => void loadMoreEmailReminders()}>Load more email reminders</Button>}
      </div>}
    </div>
  }><Badge count={notificationCount} overflowCount={99}><Button className="topbar-icon-btn" icon={<BellOutlined />} aria-label="Notifications" /></Badge></Popover>
    {canSeeIncoming && incomingSelection?.scope === incomingScope && <IncomingMailNotificationViewer key={`${incomingScope}:${incomingSelection.notice.id}`} scopeKey={`mail-notification:${session?.user.id}:${incomingSelection.notice.clientId || 0}:${incomingSelection.notice.contextType || 'Company'}:${incomingSelection.notice.contextId || 0}`} notice={incomingSelection.notice} onClose={() => setIncomingSelection(null)} />}
  </>
}

function validMailJobs(value: unknown): value is ExcelPayslipMailJob[] {
  return Array.isArray(value) && value.every(job => job && typeof job === 'object'
    && ['id', 'batchId'].every(key => typeof job[key] === 'string' && job[key].trim())
    && Number.isSafeInteger(job.clientId) && job.clientId > 0 && typeof job.clientName === 'string'
    && typeof job.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(job.month)
    && ['Queued', 'Processing', 'Completed', 'Needs attention'].includes(job.status)
    && ['total', 'completed', 'sent', 'queued', 'failed', 'missingEmail', 'skipped', 'unknown'].every(key => Number.isSafeInteger(job[key]) && job[key] >= 0 && job[key] <= job.total)
    && Number.isSafeInteger(job.percentComplete) && job.percentComplete >= 0 && job.percentComplete <= 100
    && typeof job.isComplete === 'boolean'
    && (job.dismissedAtUtc === null || (typeof job.dismissedAtUtc === 'string' && Number.isFinite(Date.parse(job.dismissedAtUtc)))))
    && new Set(value.map(job => job.id)).size === value.length
}

function MailJobProgress({ job, documentLabel = 'slips' }: { job: BulkMailJob; documentLabel?: string }) {
  const detail = [`Emails SMTP accepted ${job.acceptedEmails ?? '?'} / ${job.totalEmails ?? '?'}`, `Sent copies saved ${job.sentCopySavedEmails ?? '?'}`, `${job.total} ${documentLabel}`, ...(job.mode === 'Combined' ? ['Coordinator copy'] : []), `${documentLabel === 'slips' ? 'Slips' : 'Letters'} queued ${job.queued}`, ...(job.failed ? [`Failed ${job.failed}`] : []), ...(job.missingEmail ? [`Missing email ${job.missingEmail}`] : []), ...(job.notReleased ? [`Not released ${job.notReleased}`] : []), ...(job.sentCopyUnverifiedEmails ? [`Sent copy unverified ${job.sentCopyUnverifiedEmails}`] : []), ...(job.unknown ? [`Unknown ${job.unknown}`] : [])].join(' · ')
  return <div style={{ marginTop: 6 }}>
    <Tag color={job.status === 'Needs attention' ? 'orange' : job.isComplete ? 'green' : 'blue'}>{job.status}</Tag>
    <Typography.Text type="secondary">{job.completed} / {job.total} processed · {job.percentComplete}%</Typography.Text>
    <Progress percent={job.percentComplete} size="small" showInfo={false} status={job.status === 'Needs attention' ? 'exception' : job.isComplete ? 'success' : 'active'} aria-label={`${job.percentComplete}% processed`} />
    <Typography.Text type="secondary">{detail}</Typography.Text>
    <div><Typography.Text type="secondary">View batch progress</Typography.Text></div>
  </div>
}
