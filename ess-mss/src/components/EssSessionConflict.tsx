import { Modal } from 'antd'
import type { EssSessionConflict as SessionConflict } from '../services/essApi'
import './EssSessionConflict.css'

const sessionDate = (value?: string) => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

export function EssSessionConflict({ conflict, busy, error, onConfirm, onCancel }: {
  conflict: SessionConflict | null; busy: boolean; error: string; onConfirm: () => void; onCancel: () => void
}) {
  const started = sessionDate(conflict?.activeSession?.startedAtUtc)
  const expires = sessionDate(conflict?.activeSession?.expiresAtUtc)
  return <Modal open={Boolean(conflict)} title="Another session is already signed in" className="ess-session-conflict-modal"
    width={480} closable={!busy} maskClosable={false} keyboard={!busy} onCancel={onCancel}
    footer={<div className="ess-session-conflict-actions"><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button type="button" className="is-primary" disabled={busy} onClick={onConfirm} autoFocus>{busy ? 'Signing in...' : 'Terminate older session & sign in'}</button></div>}>
    <div className="ess-session-conflict-copy">
      <p>{conflict?.message || 'This account has an active session on another tab or device.'}</p>
      {(conflict?.activeSession?.device || started || expires) && <dl>
        {conflict?.activeSession?.device && <div><dt>Device</dt><dd>{conflict.activeSession.device}</dd></div>}
        {started && <div><dt>Signed in</dt><dd>{started}</dd></div>}
        {expires && <div><dt>Session expires</dt><dd>{expires}</dd></div>}
      </dl>}
      <p className="ess-session-conflict-note">Continue to sign out the older session and use this tab. Cancel keeps the older session signed in.</p>
      {error && <p className="ess-session-conflict-error" role="alert">{error}</p>}
    </div>
  </Modal>
}
