import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Main-workspace actions stay outside its scroll area; embedded tools keep
 * their local footer and never take over the page behind a dialog. */
export default function PageFooterPortal({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const host = anchor.current
    const local = host?.closest('[role="dialog"], .ant-drawer, .ant-modal, .component-drawer, .employee-modal, .salary-template-workspace')
    const next = host?.closest('.hrms-content') && !local ? document.getElementById('workspace-page-footer') : null
    if (next !== target) setTarget(next)
  })
  return <><span ref={anchor} hidden aria-hidden="true" />{target ? createPortal(children, target) : children}</>
}
