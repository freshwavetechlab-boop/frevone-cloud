import { useEffect, useRef } from 'react'
import { Button, Drawer, Space } from 'antd'
import { RobotOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { notifyRecruitmentChanged } from '../hooks/useRecruitmentRefresh'
import InlineRecruitmentWorkflow from './agentic/InlineRecruitmentWorkflow'
import type { AgenticChatMessage } from './agentic/AgenticChat'
import type { PipelineWorkflowDraft } from './agentic/workflows/recruitmentPipelineWorkflow'
import './agentic/RecruitmentAgenticContext.css'

type Props = { open: boolean; clientId: number; clientName: string; initialDraft?: PipelineWorkflowDraft; onClose: () => void; onSaved: (draft: PipelineWorkflowDraft) => void }
type Session = { id: string; draft?: PipelineWorkflowDraft; messages: AgenticChatMessage[]; paused?: boolean }

/** Pipeline-only entry point using the existing chat, question controls and recovery journal. */
export default function RecruitmentPipelineAgent({ open, clientId, clientName, initialDraft, onClose, onSaved }: Props) {
  const auth = useAuthSession()
  const scope = JSON.stringify([auth?.originalUser?.id, auth?.user.id, auth?.user.permissions])
  const target = String(initialDraft?.definition.id || initialDraft?.definition.pipelineCode || 'new')
  const [storedSession, setSession] = useSessionPreference<Session | null>(`recruitment.pipeline-agent:${scope}:${clientId}:${target}`, null, 'local')
  const session = storedSession && typeof storedSession.id === 'string' && Array.isArray(storedSession.messages) ? storedSession : null
  const saved = useRef<PipelineWorkflowDraft | null>(null)
  const start = () => {
    saved.current = null
    setSession({ id: `pipeline:${clientId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, draft: initialDraft ? structuredClone(initialDraft) : undefined, messages: [] })
  }
  useEffect(() => { if (open && !session) start() }, [open, clientId, target, session?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const append = (role: AgenticChatMessage['role'], text: string, tone?: AgenticChatMessage['tone']) => setSession(current => current ? {
    ...current, messages: [...current.messages, { id: `${Date.now()}:${Math.random()}`, role, text, tone }].slice(-300),
  } : current)
  const pause = () => setSession(current => current ? { ...current, paused: true } : current)
  const close = () => { pause(); onClose() }
  return <Drawer className="recruitment-agentic-drawer is-conversation" zIndex={1500} open={open} width="min(820px, 100vw)" destroyOnClose onClose={close}
    title={<span><RobotOutlined /> Pipeline agent · {clientName}</span>}
    footer={<div className="recruitment-agentic-footer"><span>{clientName} · Pipeline configuration</span><Button onClick={close}>Close</Button></div>}>
    <div className="agentic-conversation-main">
      {session?.paused ? <div className="agentic-resume-draft"><p>Your pipeline answers are saved.</p><Space><Button type="primary" onClick={() => setSession(current => current ? { ...current, paused: false } : current)}>Resume pipeline</Button><Button onClick={start}>Start new</Button></Space></div>
        : open && session && <InlineRecruitmentWorkflow key={session.id} task="pipeline-setup" sessionId={session.id} clientId={clientId} clientName={clientName}
          context={{ clientId, pipelineDefinitionId: session.draft?.definition.id || undefined, pipelineVersionId: session.draft?.version.id || undefined }} permissions={auth?.user.permissions || []} user={auth?.user}
          journalIdentity={{ scope, clientId, conversationId: `pipeline-only:${target}`, task: 'pipeline-setup', sessionId: session.id }}
          messages={session.messages} append={append} onCancel={pause}
          runner={async (_task, context) => (await import('./agentic/workflows/recruitmentPipelineWorkflow')).runRecruitmentPipelineWorkflow(context, {
            pipelineOnly: true, clientName, initialDraft: session.draft,
            onDraft: draft => setSession(current => current?.id === session.id ? { ...current, draft } : current),
            onSaved: draft => { saved.current = draft },
          })}
          onDone={() => {
            if (!saved.current) return
            const result = saved.current
            setSession(null); onClose(); onSaved(result)
            notifyRecruitmentChanged({ clientId, taskId: 'pipeline-setup' })
          }} />}
    </div>
  </Drawer>
}
