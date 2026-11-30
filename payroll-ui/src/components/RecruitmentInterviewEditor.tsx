import { postJson } from '../services/apiClient'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Card, Checkbox, DatePicker, Descriptions, Form, Input, InputNumber, Progress, Radio, Select, Space, Statistic, Switch, Table, Tag, Typography } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { useNavigate } from 'react-router-dom'
import { getInternalInterviewCapabilities } from '../services/internalInterviewService'
import { externalInterviewDestination, frevoInterviewDestination, isFrevoInterview } from '../services/interviewDelivery'
import { hasInterviewEligibility, panelRecommendationLabel } from '../services/recruitmentInterviewEligibility'
import { getInterviewFeedback, getInterviewSchedulingContext, saveInterview, saveInterviewFeedback, sendInterviewInvite } from '../services/recruitmentTalentService'
import type { RecruitmentCandidateApplication, RecruitmentInterview, RecruitmentInterviewFeedback, RecruitmentInterviewSchedulingContext, RecruitmentOpenPosition, SaveRecruitmentInterviewFeedbackCompetencyScore, WorkflowApprover } from '../types/payroll'
import SearchSelect, { selectOptions } from './SearchSelect'
import RecruitmentEditorDrawer from './RecruitmentEditorDrawer'
import RecruitmentInterviewRounds from './RecruitmentInterviewRounds'
import { useAuthSession } from './AuthGate'
import { useToast } from './ToastProvider'
import './RecruitmentInterviewEditor.css'

type CommonProps = {
  open: boolean
  applications: RecruitmentCandidateApplication[]
  panelUsers: WorkflowApprover[]
  positions?: RecruitmentOpenPosition[]
  standalone?: boolean
  onCreateStandaloneApplication?: (input: { fullName: string; email: string; phone: string; positionId: number }) => Promise<RecruitmentCandidateApplication | null>
  onClose: () => void
  onSaved: (interview?: RecruitmentInterview) => void | Promise<void>
}

type ScheduleProps = CommonProps & {
  mode: 'schedule'
  interview?: RecruitmentInterview | null
  initialApplicationId?: number
  initialStartNow?: boolean
  initialDecision?: 'Selected' | 'Rejected'
}

type FeedbackProps = CommonProps & {
  mode: 'feedback'
  interview: RecruitmentInterview
  readOnly?: boolean
}

export type RecruitmentInterviewEditorProps = ScheduleProps | FeedbackProps

type ScheduleDraft = {
  id: number
  applicationId: number
  roundCode: string
  interviewType: string
  mode: string
  range: [Dayjs, Dayjs]
  panelUserIds: number[]
  decisionApproverUserId?: number | null
  locationOrLink: string
  status: string
  result: string
  overallFeedback: string
  overallScore: number
  timeZoneId: string
}

type CompetencyDraft = Record<number, { score?: number; comments: string }>

const parsePanelIds = (interview: RecruitmentInterview) => {
  if (interview.panelUserIds?.length) return interview.panelUserIds.map(Number).filter(Number.isFinite)
  try {
    return (JSON.parse(interview.panelUserIdsJson || '[]') as unknown[]).map(Number).filter(Number.isFinite)
  } catch {
    return []
  }
}

const recommendationColor = (value: string) => /strong no|no hire/i.test(value) ? 'red' : /hold/i.test(value) ? 'gold' : /hire/i.test(value) ? 'green' : 'default'
const interviewStatusColor = (value: string) => value === 'Completed' ? 'green' : ['Cancelled', 'No Show'].includes(value) ? 'red' : value === 'Rescheduled' ? 'orange' : 'blue'

const contextFromInterview = (interview: RecruitmentInterview): RecruitmentInterviewSchedulingContext => ({
  applicationId: interview.applicationId,
  isPipelineManaged: interview.isPipelineManaged,
  pipelineStageInstanceId: interview.pipelineStageInstanceId,
  roundConfigurationId: interview.roundConfigurationId,
  pipelineStageName: interview.pipelineStageName,
  roundCode: interview.roundCode,
  interviewType: interview.interviewType,
  defaultDurationMinutes: interview.defaultDurationMinutes || 60,
  minimumPanelCount: interview.minimumPanelCount || 1,
  minimumPassingScore: interview.minimumPassingScore || 60,
  scoreInputMode: interview.scoreInputMode || 'PercentageWeighted',
  panelAggregationMethod: interview.panelAggregationMethod || 'Average',
  feedbackRequired: interview.feedbackRequired,
  calendarEnabled: interview.calendarEnabled,
  allowReschedule: interview.allowReschedule,
  timeZoneId: interview.timeZoneId || 'Asia/Kolkata',
  nextAttemptNumber: interview.attemptNumber || 1,
  competencies: interview.competencies || []
})

const initialSchedule = (interview?: RecruitmentInterview | null, applicationId = 0): ScheduleDraft => {
  if (interview) {
    const start = dayjs(interview.scheduledStart)
    const end = dayjs(interview.scheduledEnd)
    return {
      id: interview.id,
      applicationId: interview.applicationId,
      roundCode: interview.roundCode,
      interviewType: interview.interviewType,
      mode: interview.mode,
      range: [start.isValid() ? start : dayjs(), end.isValid() ? end : dayjs().add(60, 'minute')],
      panelUserIds: parsePanelIds(interview),
      decisionApproverUserId: interview.decisionApproverUserId,
      locationOrLink: externalInterviewDestination(interview.locationOrLink || ''),
      status: interview.status,
      result: interview.result,
      overallFeedback: interview.overallFeedback || '',
      overallScore: Number(interview.overallScore || 0),
      timeZoneId: interview.timeZoneId || 'Asia/Kolkata'
    }
  }
  const start = dayjs().add(1, 'day').minute(0).second(0).millisecond(0)
  return { id: 0, applicationId, roundCode: 'Round 1', interviewType: 'Technical', mode: 'Virtual', range: [start, start.add(60, 'minute')], panelUserIds: [], locationOrLink: '', status: 'Scheduled', result: 'Pending', overallFeedback: '', overallScore: 0, timeZoneId: 'Asia/Kolkata' }
}

export default function RecruitmentInterviewEditor(props: RecruitmentInterviewEditorProps) {
  return props.mode === 'schedule' ? <ScheduleEditor {...props} /> : <FeedbackEditor {...props} />
}

function ScheduleEditor({ open, interview, initialApplicationId = 0, initialStartNow = false, initialDecision, applications, panelUsers, positions = [], standalone = false, onCreateStandaloneApplication, onClose, onSaved }: ScheduleProps) {
  const session = useAuthSession()
  const notify = useToast()
  const canSchedule = !!session?.user.permissions.some(permission => ['recruitment.interview.schedule', 'recruitment.manage', 'settings.manage'].includes(permission))
  const navigate = useNavigate()
  const [internalAvailable, setInternalAvailable] = useState(false)
  const [internalDelivery, setInternalDelivery] = useState(false)
  const [draft, setDraft] = useState<ScheduleDraft>(() => initialSchedule(interview, initialApplicationId))
  const [context, setContext] = useState<RecruitmentInterviewSchedulingContext | null>(interview ? contextFromInterview(interview) : null)
  const [contextLoading, setContextLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedInterview, setSavedInterview] = useState(interview)
  const [savingApprover, setSavingApprover] = useState(false)
  const [linkApplicationId, setLinkApplicationId] = useState<number>()
  const [sendInvite, setSendInvite] = useState(!interview?.id)
  const [candidateMode, setCandidateMode] = useState<'existing' | 'new'>('existing')
  const [newCandidate, setNewCandidate] = useState({ fullName: '', email: '', phone: '', positionId: 0 })
  const [roundsRevision, setRoundsRevision] = useState(0)

  useEffect(() => {
    if (!open) return
    setSavedInterview(interview)
    const next = initialSchedule(interview, initialApplicationId)
    if (interview?.canRecordDecision && initialDecision) { next.status = 'Completed'; next.result = initialDecision }
    if (!interview?.id && initialStartNow) next.range = [dayjs(), dayjs().add(60, 'minute')]
    setDraft({ ...next, ...(!canSchedule && interview?.canRecordDecision ? { status: 'Completed', result: interview.result === 'Pending' ? 'Selected' : interview.result } : {}) })
    setContext(interview ? contextFromInterview(interview) : null)
    setSendInvite(!interview?.id)
    setInternalDelivery(!!interview && isFrevoInterview(interview.mode, interview.locationOrLink))
    setInternalAvailable(false)
    setCandidateMode(interview?.id && !interview.applicationId ? 'new' : 'existing')
    setNewCandidate({ fullName: interview?.directName || '', email: interview?.directEmail || '', phone: '', positionId: 0 })
    let active = true
    void getInternalInterviewCapabilities().then(value => { if (active) setInternalAvailable(value.enabled && value.canManage && value.acceptingNewSessions !== false) })
    return () => { active = false }
  }, [open, interview, initialApplicationId, initialStartNow, initialDecision, canSchedule])

  useEffect(() => {
    if (!open || interview?.id || !draft.applicationId) return
    let active = true
    setContextLoading(true)
    void getInterviewSchedulingContext(draft.applicationId, standalone).then(next => {
      if (!active) return
      setContext(next)
      if (next) {
        setDraft(current => {
          const start = current.range[0]
          return {
            ...current,
            roundCode: next.roundCode || next.pipelineStageName || current.roundCode,
            interviewType: next.interviewType || current.interviewType,
            timeZoneId: next.timeZoneId || 'Asia/Kolkata',
            range: [start, start.add(Math.max(1, next.defaultDurationMinutes || 60), 'minute')]
          }
        })
      }
    }).finally(() => { if (active) setContextLoading(false) })
    return () => { active = false }
  }, [open, interview?.id, draft.applicationId, standalone, roundsRevision])

  const selectedApplication = applications.find(row => row.id === draft.applicationId)
  const schedulableApplications = applications.filter(row => row.id === interview?.applicationId || hasInterviewEligibility(row))
  const candidateEligible = Boolean(interview?.id) || candidateMode === 'new' || Boolean(selectedApplication && hasInterviewEligibility(selectedApplication))
  const eligiblePanelUsers = useMemo(() => panelUsers.filter(user => !selectedApplication || user.clientId == null || user.clientId === selectedApplication.clientId), [panelUsers, selectedApplication])
  const minimumPanelCount = standalone ? 1 : context?.minimumPanelCount || 1
  const rangeValid = draft.range[0]?.isValid() && draft.range[1]?.isValid() && draft.range[1].isAfter(draft.range[0])
  const cannotReschedule = Boolean(interview?.id && context?.isPipelineManaged && !context.allowReschedule)
  const completionValid = draft.status !== 'Completed' || draft.result !== 'Pending'
  const recordingDecision = !!interview?.id && (draft.status === 'Completed' || (['Selected', 'Rejected', 'On Hold'].includes(draft.result) && draft.result !== savedInterview?.result))
  const approverChanged = Boolean(savedInterview?.id) && (draft.decisionApproverUserId || null) !== (savedInterview?.decisionApproverUserId || null)
  const canRecordDecision = savedInterview?.canRecordDecision === true
  const decisionReady = !recordingDecision || (!approverChanged && canRecordDecision)
  const destinationValid = recordingDecision || (internalDelivery ? internalAvailable : !sendInvite || Boolean(draft.locationOrLink.trim()))
  const hasNewCandidate = candidateMode === 'new' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newCandidate.email.trim())
  const hasTarget = candidateMode === 'new' ? hasNewCandidate : draft.applicationId > 0
  const roundAvailable = Boolean(interview?.id) || !context?.roundPlan || context.roundPlan.rounds.some(round => round.canSchedule)
  const canSave = candidateEligible && roundAvailable && !savingApprover && savedInterview?.status !== 'Completed' && decisionReady && (canSchedule || canRecordDecision) && hasTarget && Boolean(draft.decisionApproverUserId) && rangeValid && completionValid && destinationValid && draft.panelUserIds.length >= minimumPanelCount && !contextLoading && (Boolean(interview?.id) || standalone || context !== null)

  const saveApprover = async () => {
    if (!savedInterview?.id || !canSchedule || !approverChanged || savedInterview.status === 'Completed' || saving || savingApprover) return
    setSavingApprover(true)
    try {
      // Save only the assignment against the persisted schedule, never the unsaved result.
      const response = await saveInterview({ ...savedInterview, panelUserIds: parsePanelIds(savedInterview), decisionApproverUserId: draft.decisionApproverUserId || null })
      if (!response.ok || !response.data) return
      setSavedInterview(response.data)
      window.dispatchEvent(new Event('hrms:actions-changed'))
      await onSaved()
    } finally {
      setSavingApprover(false)
    }
  }

  const submit = async () => {
    if (!canSave) return
    setSaving(true)
    let applicationId = draft.applicationId
    if (!interview?.id && candidateMode === 'new' && newCandidate.positionId) {
      const application = await onCreateStandaloneApplication?.(newCandidate)
      if (!application) { setSaving(false); return }
      applicationId = application.id
    }
    const response = await saveInterview({
      id: draft.id,
      applicationId,
      isStandalone: standalone,
      directEmail: newCandidate.email,
      directName: newCandidate.fullName,
      directClientId: interview?.directClientId || session?.user.clientId || 0,
      roundCode: draft.roundCode,
      interviewType: draft.interviewType,
      scheduledStart: draft.range[0].format('YYYY-MM-DDTHH:mm:ss'),
      scheduledEnd: draft.range[1].format('YYYY-MM-DDTHH:mm:ss'),
      mode: draft.mode,
      locationOrLink: internalDelivery ? frevoInterviewDestination : draft.locationOrLink,
      decisionApproverUserId: draft.decisionApproverUserId || null,
      status: draft.status,
      result: draft.result,
      overallFeedback: draft.overallFeedback,
      overallScore: draft.overallScore,
      panelUserIds: draft.panelUserIds.map(Number).filter(Number.isFinite),
      timeZoneId: draft.timeZoneId
    })
    if (!response.ok) {
      setSaving(false)
      return
    }
    if (response.data?.pipelineTransitionMessage) notify(response.data.pipelineTransitionMessage, 'info')
    window.dispatchEvent(new Event('hrms:actions-changed'))
    if (!internalDelivery && sendInvite && response.data?.id && ['Scheduled', 'Rescheduled'].includes(draft.status)) {
      await sendInterviewInvite(response.data.id)
    }
    setSaving(false)
    await onSaved(response.data || undefined)
    onClose()
    if (internalDelivery && !recordingDecision && response.data?.id) navigate(`/recruitment/interview-session/${response.data.id}`)
  }

  return <RecruitmentEditorDrawer
    open={open}
    width="min(900px, 96vw)"
    eyebrow="Recruitment interview"
    title={interview?.id ? 'Update interview' : standalone ? 'New interview' : 'Schedule interview'}
    description={standalone ? 'Schedule by email or choose an application. A linked job can continue from the interview decision.' : 'Set the interview round, schedule, panel and result in one workspace.'}
    onClose={onClose}
    onSubmit={() => void submit()}
    submitText={recordingDecision ? 'Record final decision' : internalDelivery ? 'Save & configure Frevo One interview' : sendInvite ? (interview?.id ? 'Save & resend invite' : 'Schedule & send invite') : (interview?.id ? 'Save changes' : 'Schedule interview')}
    submitLoading={saving || savingApprover}
    submitDisabled={!canSave}
    destroyOnClose
  >
    <div className="interview-editor">
      {interview?.id && !interview.applicationId && canSchedule && <Card size="small" title="Link this interview to a job application" style={{ marginBottom: 12 }}><Space direction="vertical" style={{ width: '100%' }}>
      <Select style={{ width: '100%' }} value={linkApplicationId} onChange={setLinkApplicationId} placeholder="Select this candidate's job application" options={applications.filter(row => row.candidateEmail.toLowerCase() === interview.directEmail?.toLowerCase()).map(row => ({ value: row.id, label: row.positionTitle + ' · ' + row.applicationCode }))} />
      <Button disabled={!linkApplicationId} onClick={async () => { const result = await postJson('/api/recruitment/interviews/' + interview.id + '/link-application', { applicationId: linkApplicationId }, null as RecruitmentInterview | null); if (result.ok) { if (result.data?.pipelineTransitionMessage) notify(result.data.pipelineTransitionMessage, 'info'); await onSaved(); onClose() } }}>Link & update pipeline</Button>
    </Space></Card>}
    <Form disabled={!canSchedule} layout="vertical" className="interview-editor-grid">
        {standalone && !interview?.id && <Form.Item className="interview-editor-span" label="Meeting participant" required><Radio.Group value={candidateMode} onChange={event => { setCandidateMode(event.target.value); if (event.target.value === 'new') setInternalDelivery(false) }}><Radio.Button value="existing">Existing application</Radio.Button><Radio.Button value="new">Email / new candidate</Radio.Button></Radio.Group></Form.Item>}
        {candidateMode === 'existing' ? <Form.Item label="Application" required>
          <SearchSelect disabled={!canSchedule || Boolean(interview?.id)} value={draft.applicationId} onChange={value => { setContext(null); setDraft({ ...draft, applicationId: Number(value), panelUserIds: [] }) }} options={selectOptions(schedulableApplications.map(row => ({ value: row.id, label: `${row.applicationCode} - ${row.candidateName} / ${row.positionTitle}` })), 'Select application', 0)} />
        </Form.Item> : <>
          <Form.Item label="Candidate name"><Input value={newCandidate.fullName} onChange={event => setNewCandidate({ ...newCandidate, fullName: event.target.value })} placeholder="Full name" /></Form.Item>
          <Form.Item label="Candidate email" required><Input value={newCandidate.email} onChange={event => setNewCandidate({ ...newCandidate, email: event.target.value })} placeholder="name@example.com" /></Form.Item>
          <Form.Item className="interview-editor-span" label="Job / open position (optional)"><Select allowClear showSearch optionFilterProp="label" value={newCandidate.positionId || undefined} onChange={positionId => setNewCandidate({ ...newCandidate, positionId: Number(positionId) })} options={positions.filter(row => !['Closed', 'Cancelled', 'Filled'].includes(row.status)).map(row => ({ value: row.id, label: `${row.positionCode} — ${row.positionTitle}` }))} placeholder="Choose open position" /></Form.Item>
        </>}
        <Form.Item label="Time zone"><Select value={draft.timeZoneId} onChange={timeZoneId => setDraft({ ...draft, timeZoneId })} options={[{ value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST)' }, { value: 'UTC', label: 'UTC' }]} /></Form.Item>
        <Form.Item label="Round" required><Input disabled={!canSchedule || Boolean(context?.isPipelineManaged && !context.settingsMissing)} value={draft.roundCode} onChange={event => setDraft({ ...draft, roundCode: event.target.value })} /></Form.Item>
        <Form.Item label="Interview type" required><Select disabled={!canSchedule || Boolean(context?.isPipelineManaged && !context.settingsMissing)} value={draft.interviewType} onChange={interviewType => setDraft({ ...draft, interviewType })} options={['Technical', 'HR', 'Managerial', 'Client', 'Panel'].map(value => ({ value, label: value }))} /></Form.Item>
        <Form.Item className="interview-editor-span" label="Date and time" required extra={cannotReschedule ? 'Rescheduling is disabled in this pipeline round.' : `${context?.defaultDurationMinutes || 60} minute minimum duration.`}>
          <DatePicker.RangePicker disabled={!canSchedule || cannotReschedule} showTime={{ format: 'HH:mm' }} format="DD MMM YYYY, HH:mm" value={draft.range} onChange={values => values?.[0] && values?.[1] && setDraft({ ...draft, range: [values[0], values[1]] })} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item label="Mode"><Select value={draft.mode} onChange={mode => { setDraft({ ...draft, mode }); if (mode !== 'Virtual') setInternalDelivery(false) }} options={['Virtual', 'Face-to-Face', 'Telephonic'].map(value => ({ value, label: value }))} /></Form.Item>
        {draft.mode === 'Virtual' && <Form.Item label="Interview with Frevo One" extra={internalAvailable ? 'ON: interview inside this portal. OFF: use your existing Meet / Teams / Zoom link.' : 'Frevo One video is not enabled or is paused on this server. External meeting links remain available.'}><Switch aria-label="Interview with Frevo One" checked={internalDelivery} disabled={!canSchedule || (candidateMode === 'new' && !newCandidate.positionId) || (!internalAvailable && !internalDelivery)} onChange={setInternalDelivery} checkedChildren="ON" unCheckedChildren="OFF" /></Form.Item>}
        {!internalDelivery && <Form.Item label={draft.mode === 'Virtual' ? 'Meeting link' : 'Location / contact'}><Input value={draft.locationOrLink} onChange={event => setDraft({ ...draft, locationOrLink: event.target.value })} /></Form.Item>}
        <Form.Item className="interview-editor-span" label="Panel members" required extra={`At least ${minimumPanelCount} panel member(s) are required.`}>
          <Select mode="multiple" value={draft.panelUserIds} onChange={values => setDraft({ ...draft, panelUserIds: values.map(Number) })} options={eligiblePanelUsers.map(user => ({ value: user.id, label: `${user.displayName} - ${user.email}` }))} showSearch optionFilterProp="label" placeholder="Select interview panel" />
        </Form.Item>
<Form.Item className="interview-editor-span" label="Final decision approver" extra="After panel feedback, this user records Select / Reject. Choose a user with interview access. Existing unassigned rounds retain HR scheduling permissions."><Select allowClear showSearch optionFilterProp="label" disabled={!canSchedule || savingApprover || savedInterview?.status === 'Completed'} value={draft.decisionApproverUserId || undefined} onChange={value => setDraft({ ...draft, decisionApproverUserId: value || null })} options={eligiblePanelUsers.map(user => ({ value: user.id, label: `${user.displayName} — ${user.email}` }))} placeholder="Choose decision approver" />
          {approverChanged && <Alert style={{ marginTop: 8 }} type="info" showIcon message="Approver selection is not saved yet" description="Save this assignment first, then record the final decision. Your selected result will stay in this form." action={<Button disabled={!canSchedule || saving} loading={savingApprover} onClick={() => void saveApprover()}>Save approver</Button>} />}
        </Form.Item>
        {internalDelivery ? <Alert className="interview-editor-span" type="info" message="Next: choose Human / AI / Hybrid, questions and consent settings. Send separate candidate/panel invites from the internal session page after configuration." /> : <Form.Item className="interview-editor-span" extra={sendInvite && !draft.locationOrLink.trim() ? 'Add the meeting link or location before sending the invite.' : 'Uses the configured notification email service.'}>
          <Checkbox checked={sendInvite} onChange={event => setSendInvite(event.target.checked)}>Email invite to candidate and selected panel after saving</Checkbox>
        </Form.Item>}
        <Form.Item label="Status"><Select disabled={!canSchedule} value={draft.status} onChange={status => setDraft({ ...draft, status })} options={['Scheduled', 'Rescheduled', ...(canRecordDecision ? ['Completed'] : []), 'Cancelled', 'No Show'].map(value => ({ value, label: value }))} /></Form.Item>
        <Form.Item label="Result"><Select disabled={!canRecordDecision} value={draft.result} onChange={result => setDraft({ ...draft, result })} options={['Pending', 'Selected', 'Rejected', 'On Hold', 'No Show', 'Reschedule'].map(value => ({ value, label: value }))} /></Form.Item>
        <Form.Item className="interview-editor-span" label="HR summary"><Input.TextArea disabled={!canSchedule && !interview?.canRecordDecision} rows={3} value={draft.overallFeedback} onChange={event => setDraft({ ...draft, overallFeedback: event.target.value })} /></Form.Item>
      </Form>

      {!candidateEligible && draft.applicationId > 0 && <Alert type="warning" showIcon message="Review candidate eligibility before scheduling" description="The application must have verified eligibility and meet its ATS shortlist cutoff." />}
      {!standalone && draft.applicationId > 0 && !contextLoading && !context && !interview?.id && <Alert type="warning" showIcon message="Interview cannot be scheduled from the application's current stage" description="Move the application to a configured Interview pipeline stage and ensure that stage has an interview-round configuration." />}
      {!standalone && draft.applicationId > 0 && <RecruitmentInterviewRounds key={draft.applicationId} applicationId={draft.applicationId} onChanged={() => setRoundsRevision(value => value + 1)} />}
      {!roundAvailable && <Alert type="info" showIcon message={context?.roundPlan?.complete ? 'All configured rounds have cleared.' : 'Complete the active round before scheduling the next round.'} />}
      {recordingDecision && !approverChanged && !canRecordDecision && <Alert type="warning" showIcon message="Final decision is not available to you yet" description="The saved approver must record the decision after the required panel feedback is complete." />}
      {!completionValid && <Alert type="warning" showIcon message="Select a final result before marking this interview completed." />}
      {context?.settingsMissing && <Alert showIcon type="warning" message="Complete round name, interview type, date/time, panel and decision approver for this candidate." description="This job has no round defaults. The entered details are saved on this interview; all panel feedback is required before a final decision." />}
      {context && <Card size="small" className="interview-round-card" title={<Space><span>{context.pipelineStageName || context.roundCode}</span>{context.isPipelineManaged && <Tag color="purple">Pipeline managed</Tag>}</Space>}>
        <Descriptions size="small" column={{ xs: 1, sm: 2, md: 4 }}>
          <Descriptions.Item label="Attempt">{context.nextAttemptNumber}</Descriptions.Item>
          <Descriptions.Item label="Passing score">{context.minimumPassingScore}%</Descriptions.Item>
          <Descriptions.Item label="Feedback">{context.feedbackRequired ? 'Required' : 'Optional'}</Descriptions.Item>
          <Descriptions.Item label="Calendar">{context.calendarEnabled ? 'Enabled' : 'Manual scheduling'}</Descriptions.Item>
        </Descriptions>
        {!!context.competencies.length && <div className="interview-competency-tags">{context.competencies.map(row => <Tag key={row.id}>{row.competencyName} · {row.weightPercent}%</Tag>)}</div>}
      </Card>}
    </div>
  </RecruitmentEditorDrawer>
}

function FeedbackEditor({ open, interview, panelUsers, onClose, onSaved, readOnly: requestedReadOnly = false }: FeedbackProps) {
  const [rows, setRows] = useState<RecruitmentInterviewFeedback[]>([])
  const session = useAuthSession()
  const canChoosePanel = session?.user.clientId == null && Boolean(session?.user.roles.includes('super_admin'))
  const readOnly = requestedReadOnly || (!canChoosePanel && !parsePanelIds(interview).includes(session?.user.id || 0))
  const [editing, setEditing] = useState(false)
  const [panelUserId, setPanelUserId] = useState(0)
  const [recommendation, setRecommendation] = useState('Hire')
  const [overallScore, setOverallScore] = useState(0)
  const [comments, setComments] = useState('')
  const [competencyDraft, setCompetencyDraft] = useState<CompetencyDraft>({})
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const panelIds = useMemo(() => parsePanelIds(interview).filter(id => canChoosePanel || id === session?.user.id), [interview, canChoosePanel, session?.user.id])
  const competencies = interview.competencies || []

  const resetForm = () => {
    setPanelUserId(canChoosePanel ? 0 : session?.user.id || 0)
    setEditing(false)
    setRecommendation('Hire')
    setOverallScore(0)
    setComments('')
    setCompetencyDraft(Object.fromEntries(competencies.map(row => [row.id, { score: undefined, comments: '' }])))
  }

  useEffect(() => {
    if (!open) return
    let active = true
    resetForm()
    setLoading(true)
    void getInterviewFeedback(interview.id).then(next => { if (active) setRows(next) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  // Reset whenever a different interview is opened. Competencies are part of the interview snapshot.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, interview.id])

  const selectedScores = competencies.map(row => ({ competency: row, draft: competencyDraft[row.id] })).filter(row => row.draft?.score != null)
  const selectedWeight = selectedScores.reduce((sum, row) => sum + Number(row.competency.weightPercent || 0), 0)
  const pointsMode = interview.scoreInputMode === 'Points'
  const totalPoints = selectedScores.reduce((sum, row) => sum + Number(row.draft?.score || 0), 0)
  const weightedScore = competencies.length
    ? (selectedWeight > 0 ? pointsMode ? totalPoints * 100 / selectedWeight : selectedScores.reduce((sum, row) => sum + Number(row.draft?.score || 0) * Number(row.competency.weightPercent || 0), 0) / selectedWeight : 0)
    : overallScore
  const allRequiredScoresPresent = !interview.feedbackRequired || !competencies.length || competencies.every(row => competencyDraft[row.id]?.score != null)
  const hasConfiguredScore = !competencies.length || selectedScores.length > 0
  const feedbackBlocked = ['Cancelled', 'No Show'].includes(interview.status)
  const canSubmit = !feedbackBlocked && panelUserId > 0 && allRequiredScoresPresent && hasConfiguredScore
  const visibleRows = canChoosePanel ? rows : rows.filter(row => row.panelUserId === session?.user.id)
  const pendingPanelIds = panelIds.filter(id => !visibleRows.some(row => row.panelUserId === id))
  const nextPendingPanelId = pendingPanelIds[0] || 0
  const showFeedbackForm = !loading && !readOnly && !feedbackBlocked && (editing || visibleRows.length === 0 || pendingPanelIds.length > 0)

  useEffect(() => {
    if (open && canChoosePanel && !loading && !editing && !panelUserId && nextPendingPanelId)
      setPanelUserId(nextPendingPanelId)
  }, [open, canChoosePanel, loading, editing, panelUserId, nextPendingPanelId])

  const editFeedback = (row: RecruitmentInterviewFeedback) => {
    if (!canChoosePanel && row.panelUserId !== session?.user.id) return
    setEditing(true)
    const scoreLookup = new Map((row.competencyScores || []).map(score => [score.interviewStageCompetencyId, score]))
    setPanelUserId(row.panelUserId)
    setRecommendation(row.recommendation || 'Hire')
    setOverallScore(Number(row.overallScore || 0))
    setComments(row.comments || '')
    setCompetencyDraft(Object.fromEntries(competencies.map(competency => {
      const score = scoreLookup.get(competency.id)
      return [competency.id, { score: score ? Number(score.score) : undefined, comments: score?.comments || '' }]
    })))
  }

  const submit = async () => {
    if (!canSubmit) return
    setSaving(true)
    const competencyScores: SaveRecruitmentInterviewFeedbackCompetencyScore[] = selectedScores.map(row => ({ interviewStageCompetencyId: row.competency.id, score: Number(row.draft?.score || 0), comments: row.draft?.comments || '' }))
    const response = await saveInterviewFeedback(interview.id, { panelUserId, overallScore: Number(weightedScore.toFixed(2)), recommendation, competencyScoresJson: '{}', comments, competencyScores })
    setSaving(false)
    if (!response.ok) return
    setRows(await getInterviewFeedback(interview.id))
    window.dispatchEvent(new Event('hrms:actions-changed'))
    resetForm()
    await onSaved(interview)
  }

  return <RecruitmentEditorDrawer
    open={open}
    width="min(980px, 96vw)"
    eyebrow={interview.status === 'Completed' ? 'Completed interview' : readOnly ? 'Panel feedback review' : 'Panel feedback'}
    title={`${interview.candidateName} · ${interview.roundCode}`}
    description={readOnly ? 'Review submitted panel scores, recommendations and comments.' : "Review submitted feedback and capture this panel member's evidence and recommendation."}
    onClose={onClose}
    onSubmit={showFeedbackForm ? () => void submit() : undefined}
    submitText="Save feedback"
    submitLoading={saving}
    submitDisabled={!canSubmit}
    closeText="Close"
    destroyOnClose
  >
    <div className="interview-editor feedback-editor">
      <Descriptions size="small" bordered column={{ xs: 1, sm: 2, md: 4 }}>
        <Descriptions.Item label="Position">{interview.positionTitle}</Descriptions.Item>
        <Descriptions.Item label="Schedule">{dayjs(interview.scheduledStart).format('DD MMM YYYY, HH:mm')}</Descriptions.Item>
        <Descriptions.Item label="Passing score">{interview.minimumPassingScore || 0}%</Descriptions.Item>
        <Descriptions.Item label="Status"><Space size={4}><Tag color={interviewStatusColor(interview.status)}>{interview.status}</Tag>{interview.feedbackRequired ? <Tag color="red">Feedback required</Tag> : <Tag>Feedback optional</Tag>}</Space></Descriptions.Item>
      </Descriptions>

      {!readOnly && (loading || visibleRows.length > 0) && <Card size="small" title={canChoosePanel ? 'Submitted panel feedback' : 'Your submitted feedback'} loading={loading}>
        <Table<RecruitmentInterviewFeedback> rowKey="id" size="small" pagination={false} dataSource={visibleRows} columns={[
          { title: 'Panel member', dataIndex: 'panelUserName', render: value => <Tag color="blue">{String(value || session?.user.displayName || session?.user.email || 'You')}</Tag> },
          { title: 'Score', dataIndex: 'overallScore', render: value => <Tag color={Number(value || 0) >= (interview.minimumPassingScore || 0) ? 'green' : 'red'}>{Number(value || 0).toFixed(2)}%</Tag> },
          { title: 'Recommendation', dataIndex: 'recommendation', render: value => <Tag color={recommendationColor(String(value || ''))}>{panelRecommendationLabel(String(value || ''))}</Tag> },
          { title: 'Submitted', dataIndex: 'submittedAt', render: value => <Tag color="green">{dayjs(String(value)).format('DD MMM YYYY, HH:mm')}</Tag> },
          { title: '', key: 'action', width: 80, render: (_, row) => (canChoosePanel || row.panelUserId === session?.user.id) ? <Button size="small" onClick={() => editFeedback(row)}>{canChoosePanel ? 'Edit feedback' : 'Edit my feedback'}</Button> : null }
        ]} locale={{ emptyText: 'No panel feedback submitted yet.' }} />
      </Card>}

      {readOnly && <Card size="small" title="Submitted panel feedback" loading={loading}>
        {!loading && !visibleRows.length && <Alert type="info" showIcon message="No panel feedback has been submitted." />}
        <div className="submitted-feedback-list">{visibleRows.map(row => <Card size="small" key={row.id} title={row.panelUserName || session?.user.displayName || session?.user.email || 'Your feedback'} extra={<Space wrap><Tag color={Number(row.overallScore || 0) >= (interview.minimumPassingScore || 0) ? 'green' : 'red'}>{Number(row.overallScore || 0).toFixed(2)} / 100</Tag><Tag color={recommendationColor(row.recommendation || '')}>Panel recommendation: {panelRecommendationLabel(row.recommendation || 'Not provided')}</Tag></Space>}>
          <Descriptions size="small" bordered column={{ xs: 1, sm: 2 }}>
            <Descriptions.Item label="Submitted">{dayjs(row.submittedAt).format('DD MMM YYYY, HH:mm')}</Descriptions.Item>
            <Descriptions.Item label="Score source">{row.scoreSource || 'Panel feedback'}</Descriptions.Item>
            <Descriptions.Item label="Overall comments" span={2}>{row.comments || 'No comments recorded.'}</Descriptions.Item>
          </Descriptions>
          {!!row.competencyScores?.length && <Table rowKey="id" size="small" pagination={false} dataSource={row.competencyScores} columns={[
            { title: 'Competency', dataIndex: 'competencyName' },
            { title: 'Weight', dataIndex: 'weightPercent', render: value => `${Number(value || 0).toFixed(0)}%` },
            { title: 'Score', dataIndex: 'score', render: value => `${Number(value || 0).toFixed(2)} / 100` },
            { title: 'Observation', dataIndex: 'comments', render: value => value || '-' }
          ]} />}
        </Card>)}</div>
      </Card>}

      {!readOnly && !panelIds.length && <Alert type="warning" showIcon message="No panel members are assigned to this interview." />}
      {!readOnly && feedbackBlocked && <Alert type="error" showIcon message={`Feedback cannot be submitted for an interview marked ${interview.status}.`} />}
      {showFeedbackForm && <Form layout="vertical" className="interview-editor-grid">
        <Form.Item label="Panel member" required>
          {canChoosePanel ? <SearchSelect value={panelUserId} onChange={value => { const id = Number(value); const existing = visibleRows.find(row => row.panelUserId === id); existing ? editFeedback(existing) : resetFormWithPanel(id, competencies, setPanelUserId, setRecommendation, setOverallScore, setComments, setCompetencyDraft) }} options={selectOptions(panelIds.map(id => ({ value: id, label: panelUsers.find(user => user.id === id)?.displayName || `User #${id}` })), 'Select panel member', 0)} /> : <Tag className="feedback-panel-chip" color="blue">{session?.user.displayName || session?.user.email || 'Assigned panel member'}</Tag>}
        </Form.Item>
        <Form.Item label="Panel recommendation (not the final decision)" required><Select value={recommendation} onChange={setRecommendation} options={['Strong Hire', 'Hire', 'On Hold', 'No Hire', 'Strong No Hire'].map(value => ({ value, label: panelRecommendationLabel(value) }))} /></Form.Item>

        {!!competencies.length && <div className="interview-editor-span competency-score-grid">
          <div className="competency-score-heading"><div><Typography.Title level={5}>Configured competencies</Typography.Title><Typography.Text type="secondary">{pointsMode ? 'Enter actual points up to each configured maximum.' : 'Enter percentages; weights are applied automatically.'}</Typography.Text></div><Statistic title={pointsMode ? 'Total points' : 'Weighted score'} value={Number((pointsMode ? totalPoints : weightedScore).toFixed(2))} suffix={`/ ${pointsMode ? competencies.reduce((sum, row) => sum + Number(row.weightPercent || 0), 0) : 100}`} /></div>
          {competencies.map(competency => {
            const value = competencyDraft[competency.id]?.score
            const maximum = pointsMode ? Number(competency.weightPercent) : 100
            return <Card size="small" key={competency.id} title={competency.competencyName} extra={<Space><Tag color="blue">{pointsMode ? `${competency.weightPercent} max points` : `${competency.weightPercent}% weight`}</Tag><Tag color={value != null && value >= competency.minimumScore ? 'green' : 'orange'}>Minimum {competency.minimumScore}</Tag></Space>}>
              <div className="competency-score-row">
                <InputNumber min={0} max={maximum} precision={2} value={value} onChange={score => setCompetencyDraft(current => ({ ...current, [competency.id]: { ...current[competency.id], score: score == null ? undefined : Number(score) } }))} placeholder={`0 - ${maximum}`} />
                <Progress percent={maximum > 0 ? Number(value || 0) * 100 / maximum : 0} showInfo={false} status={value != null && value < competency.minimumScore ? 'exception' : 'normal'} />
                <Input placeholder="Competency-specific observation" value={competencyDraft[competency.id]?.comments || ''} onChange={event => setCompetencyDraft(current => ({ ...current, [competency.id]: { ...current[competency.id], comments: event.target.value } }))} />
              </div>
            </Card>
          })}
        </div>}

        {!competencies.length && <Form.Item label="Overall score" required><InputNumber min={0} max={100} precision={2} value={overallScore} onChange={value => setOverallScore(Number(value || 0))} /></Form.Item>}
        <Form.Item className="interview-editor-span" label="Overall comments"><Input.TextArea rows={4} value={comments} onChange={event => setComments(event.target.value)} placeholder="Capture evidence, strengths, concerns and hiring rationale." /></Form.Item>
      </Form>}
    </div>
  </RecruitmentEditorDrawer>
}

function resetFormWithPanel(
  panelUserId: number,
  competencies: RecruitmentInterview['competencies'],
  setPanelUserId: (value: number) => void,
  setRecommendation: (value: string) => void,
  setOverallScore: (value: number) => void,
  setComments: (value: string) => void,
  setCompetencyDraft: (value: CompetencyDraft) => void
) {
  setPanelUserId(panelUserId)
  setRecommendation('Hire')
  setOverallScore(0)
  setComments('')
  setCompetencyDraft(Object.fromEntries(competencies.map(row => [row.id, { score: undefined, comments: '' }])))
}
