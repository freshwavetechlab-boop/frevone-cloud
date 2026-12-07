import { useClientAssistantPolicy } from '../../hooks/useClientAssistantPolicy'
import { useAuthSession } from '../AuthGate'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Dropdown, Tooltip } from 'antd'
import { RobotOutlined } from '@ant-design/icons'
import './AgenticModeProvider.css'

export type AgenticAction = { id: string; title: string; description?: string; disabled?: boolean; primary?: boolean; run: () => void }
type RegisteredAction = AgenticAction & { owner: symbol }
type AgenticRegistry = { actions: AgenticAction[]; register: (action: AgenticAction) => () => void }
const Context = createContext<AgenticRegistry | null>(null)

// Modules register authorized tasks with their own scoped handlers. The shell
// discovers actions without knowing their forms, routes, APIs or business rules.
export function AgenticModeProvider({ children }: { children: ReactNode }) {
  const [registry, setRegistry] = useState<ReadonlyMap<string, RegisteredAction>>(() => new Map())
  const register = useCallback((action: AgenticAction) => {
    const owner = Symbol(action.id)
    setRegistry(current => new Map(current).set(action.id, { ...action, owner }))
    return () => setRegistry(current => {
      if (current.get(action.id)?.owner !== owner) return current
      const next = new Map(current); next.delete(action.id); return next
    })
  }, [])
  const value = useMemo(() => ({ actions: [...registry.values()], register }), [registry, register])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useRegisterAgenticAction(action: AgenticAction | null) {
  const registry = useContext(Context)
  const current = useRef(action)
  current.current = action
  const register = registry?.register
  const id = action?.id, title = action?.title, description = action?.description, disabled = action?.disabled, primary = action?.primary
  useEffect(() => {
    if (!register || !id || !title) return
    return register({ id, title, description, disabled, primary, run: () => { if (!current.current?.disabled) current.current?.run() } })
  }, [register, id, title, description, disabled, primary])
}

export function AgenticModeButton() {
  const auth = useAuthSession()
  const clientId = Number(auth?.user.clientId || new URLSearchParams(window.location.search).get('clientId') || 0)
  const policy = useClientAssistantPolicy(clientId)
  const registry = useContext(Context)
  const actions = registry?.actions || []
  if (!actions.length || clientId > 0 && !policy.agenticModeEnabled) return null
  const primary = actions.find(action => action.primary && !action.disabled)
  const direct = primary || (actions.length === 1 ? actions[0] : undefined)
  const button = <Button className="agentic-mode-button" icon={<RobotOutlined />} aria-label="Agentic mode"
    disabled={actions.every(action => action.disabled)} onClick={direct?.run}>
    <span className="agentic-mode-button-label">Agentic mode</span>
  </Button>
  return direct ? <Tooltip title={direct.description || direct.title}>{button}</Tooltip>
    : <Dropdown trigger={['click']} menu={{ items: actions.map(action => ({ key: action.id, label: action.title,
      disabled: action.disabled, onClick: action.run })) }}>{button}</Dropdown>
}
