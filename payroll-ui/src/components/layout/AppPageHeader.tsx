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
  return <header className={`hrms-page-header${slots ? ' recruitment-page-header' : ''}${attendance ? ' attendance-review-header' : ''}`}>
    <div className="hrms-page-heading">
      <span className="hrms-page-icon" aria-hidden="true">{icon}</span>
      <div className="hrms-page-copy">
        <div className="hrms-page-context-row">
          <Breadcrumb className="hrms-page-breadcrumb" items={breadcrumbs} />
          <div className="hrms-page-actions">{actions}{slots && !externalClientScope && <span id={`${slots}-client-controls`} />}</div>
        </div>
        {attendance ? <div className="attendance-review-title-row"><h1>{title}</h1><span id="attendance-review-navigation-controls" /></div> : <h1>{title}</h1>}
        {slots ? <div className="recruitment-title-controls"><span id={`${slots}-view-controls`} /><span id={`${slots}-page-controls`} /></div> : <p>{description}</p>}
      </div>
    </div>
  </header>
}

const HeaderPortalScope = createContext('')
export const PageHeaderPortalScope = HeaderPortalScope.Provider
export function PageHeaderPortal({ slot, children }: { slot: string; children: ReactNode }) {
  const prefix = useContext(HeaderPortalScope)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  // Route state can add / replace the header slots after this child first mounts.
  useEffect(() => { const element = document.getElementById(prefix ? `${prefix}:${slot}` : slot); if (element !== target) setTarget(element) })
  return target ? createPortal(children, target) : null
}
