import { useEffect } from 'react'
import { Button, Drawer, Space } from 'antd'
import { RobotOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import InlineRecruitmentWorkflow from './agentic/InlineRecruitmentWorkflow'
import type { AgenticChatMessage } from './agentic/AgenticChat'
import type { JobDescriptionConfigurationDraft } from './agentic/workflows/recruitmentPlanningWorkflow'
import type { RecruitmentRequisition, SaveRecruitmentRequisition } from '../types/payroll'
import type { RecruitmentJobDescriptionVersion } from '../types/recruitmentOrchestration'
import './agentic/RecruitmentAgenticContext.css'

type Props = {
  open: boolean; clientId: number; clientName: string; initialDraft: JobDescriptionConfigurationDraft
  onClose: () => void; onSaved: (requestId: number) => void
  onSave: (request: SaveRecruitmentRequisition, description: RecruitmentJobDescriptionVersion, source: File | null) => Promise<RecruitmentRequisition | undefined>
}
type Session = { id: string; draft: JobDescriptionConfigurationDraft; messages: AgenticChatMessage[]; paused?: boolean }

export default function RecruitmentJobDescriptionAgent({ open, clientId, clientName, initialDraft, onClose, onSaved, onSave }: Props) {
  const auth = useAuthSession()
  const scope = JSON.stringify([auth?.originalUser?.id, auth?.user.id, auth?.user.permissions])
  const target = String(initialDraft.request.id || initialDraft.request.externalPositionCode || 'new')
  const [stored, setSession] = useSessionPreference<Session | null>(`recruitment.jd-agent:${scope}:${clientId}:${target}`, null, 'local')
  const session = stored && typeof stored.id === 'string' && stored.draft?.request?.clientId === clientId && Array.isArray(stored.messages) ? stored : null
  const start = () => setSession({ id: `jd:${clientId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, draft: structuredClone(initialDraft), messages: [] })
  useEffect(() => { if (open && !session) start() }, [open, clientId, target, session?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const append = (role: AgenticChatMessage['role'], text: string, tone?: AgenticChatMessage['tone']) => setSession(current => current ? {
    ...current, messages: [...current.messages, { id: `${Date.now()}:${Math.random()}`, role, text, tone }].slice(-300),
  } : current)
  const pause = () => setSession(current => current ? { ...current, paused: true } : current)
  const close = () => { pause(); onClose() }
  return <Drawer className="recruitment-agentic-drawer is-conversation" zIndex={1500} open={open} width="min(820px, 100vw)" destroyOnClose onClose={close}
    title={<span><RobotOutlined /> JD agent · {clientName}</span>}
    footer={<div className="recruitment-agentic-footer"><span>{clientName} · Hiring request, JD &amp; ATS</span><Button onClick={close}>Close</Button></div>}>
    <div className="agentic-conversation-main">
      {session?.paused ? <div className="agentic-resume-draft"><p>Your JD answers are saved.</p><Space><Button type="primary" onClick={() => setSession(current => current ? { ...current, paused: false } : current)}>Resume JD</Button><Button onClick={start}>Start new</Button></Space></div>
        : open && session && <InlineRecruitmentWorkflow key={session.id} task="jd" sessionId={session.id} clientId={clientId} clientName={clientName}
          context={{ clientId, requisitionId: session.draft.request.id || undefined, jobDescriptionId: session.draft.description?.id || undefined }} permissions={auth?.user.permissions || []} user={auth?.user}
          journalIdentity={{ scope, clientId, conversationId: `jd-only:${target}`, task: 'jd', sessionId: session.id }}
          messages={session.messages} append={append} onCancel={pause}
          runner={async (_task, context) => (await import('./agentic/workflows/recruitmentPlanningWorkflow')).runRecruitmentJobDescriptionConfiguration(context, { initialDraft: session.draft, onSave })}
          onDone={result => {
            append('assistant', result.message, result.pending ? 'info' : 'success')
            if (!result.pending && result.patch?.requisitionId) { setSession(null); onClose(); onSaved(result.patch.requisitionId) }
            else pause()
          }} />}
    </div>
  </Drawer>
}
