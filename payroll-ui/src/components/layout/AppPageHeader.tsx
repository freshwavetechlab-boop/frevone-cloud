import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Breadcrumb } from 'antd'
import type { BreadcrumbProps } from 'antd'

export default function AppPageHeader({ title, description, icon, breadcrumbs, actions, recruitment = false, workspace, externalClientScope = false }: {
  title: string
  description: string
  icon: ReactNode
  breadcrumbs: BreadcrumbProps['items']
  actions?: ReactNode
  workspace?: string
  recruitment?: boolean
  externalClientScope?: boolean
}) {
  const slots = workspace || (recruitment ? 'recruitment' : '')
  const attendance = slots === 'attendance-review'
  return <header aria-label={title} aria-description={description} className={`hrms-page-header is-compact${slots ? ' recruitment-page-header' : ''}${attendance ? ' attendance-review-header' : ''}`}>
    <div className="hrms-page-heading">
      <span className="hrms-page-icon" aria-hidden="true">{icon}</span>
      <div className="hrms-page-copy">
        <div className="hrms-page-context-row">
          <Breadcrumb className="hrms-page-breadcrumb" items={breadcrumbs} />
          <div className="hrms-page-actions">{actions}{slots && !externalClientScope && <span id={`${slots}-client-controls`} />}{slots && <span className="hrms-page-view-menu" id={`${slots}-view-controls`} />}{slots && !attendance && <span className="hrms-page-inline-controls" id={`${slots}-page-controls`} />}</div>
        </div>
        {attendance && <div className="recruitment-title-controls"><span id="attendance-review-navigation-controls" /><span id={`${slots}-page-controls`} /></div>}
      </div>
    </div>
  </header>
}

const HeaderPortalScope = createContext('')
export const PageHeaderPortalScope = HeaderPortalScope.Provider
export function resolveHeaderPortalTarget(slot: string, prefix: string, find: (id: string) => HTMLElement | null) {
  // Assistant drawers keep their private controls. Primary workspace selectors
  // share the shell's top-bar location without changing their existing handlers.
  if (prefix) return find(`${prefix}:${slot}`)
  if (slot.endsWith('-client-controls')) {
    const shell = find('workspace-client-controls')
    if (shell) return shell.getAttribute('data-shell-client-scope') === 'true' ? null : shell
  }
  return find(slot)
}
export function PageHeaderPortal({ slot, children }: { slot: string; children: ReactNode }) {
  const prefix = useContext(HeaderPortalScope)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  // Route state can add / replace the header slots after this child first mounts.
  useEffect(() => { const element = resolveHeaderPortalTarget(slot, prefix, id => document.getElementById(id)); if (element !== target) setTarget(element) })
  return target ? createPortal(children, target) : null
}
