import { useMemo, useState, type ReactNode } from 'react'
import { Button, Checkbox } from 'antd'
import { DownOutlined, EyeInvisibleOutlined, EyeOutlined, UnorderedListOutlined } from '@ant-design/icons'
import {
  navigationDescendantIds,
  navigationIsVisible,
  navigationVisibilityModules,
  type NavigationVisibilityNode,
} from '../utils/navigationVisibility'
import './NavigationVisibilityGrid.css'

type NavigationVisibilityGridProps = {
  hiddenIds: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
}

/** Navigation preferences stay separate from the role's action permissions. */
export default function NavigationVisibilityGrid({ hiddenIds, onChange, disabled = false }: NavigationVisibilityGridProps) {
  const catalogue = useMemo(() => {
    const nodes: NavigationVisibilityNode[] = []
    const parents = new Map<string, string[]>()
    const visit = (node: NavigationVisibilityNode, ancestors: string[]) => {
      nodes.push(node)
      parents.set(node.id, ancestors)
      node.children?.forEach(child => visit(child, [...ancestors, node.id]))
    }
    navigationVisibilityModules.forEach(node => visit(node, []))
    return {
      nodes,
      parents,
      byId: new Map(nodes.map(node => [node.id, node])),
      allIds: new Set(nodes.map(node => node.id)),
      leaves: nodes.filter(node => !node.children?.length),
      branchIds: nodes.filter(node => node.children?.length).map(node => node.id),
    }
  }, [])
  // Module contents are open initially; deeper groups can be opened together.
  const [expanded, setExpanded] = useState(() => new Set(navigationVisibilityModules.map(node => node.id)))
  const allExpanded = catalogue.branchIds.every(id => expanded.has(id))
  const visibleById = useMemo(() => new Map(catalogue.nodes.map(node => [node.id, navigationIsVisible(hiddenIds, node.id)])), [catalogue, hiddenIds])
  const counts = useMemo(() => {
    const result = new Map<string, { shown: number; total: number }>()
    const visit = (node: NavigationVisibilityNode): { shown: number; total: number } => {
      const count = node.children?.length
        ? node.children.map(visit).reduce((sum, child) => ({ shown: sum.shown + child.shown, total: sum.total + child.total }), { shown: 0, total: 0 })
        : { shown: visibleById.get(node.id) ? 1 : 0, total: 1 }
      result.set(node.id, count)
      return count
    }
    navigationVisibilityModules.forEach(visit)
    return result
  }, [visibleById])
  const visibleMenus = catalogue.leaves.filter(node => visibleById.get(node.id)).length
  const toggleExpanded = (id: string) => setExpanded(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const toggle = (node: NavigationVisibilityNode, show: boolean) => {
    if (disabled) return
    const next = new Set(hiddenIds)
    // Expand an inherited hide into individual hidden descendants before making
    // one child visible. Its previously hidden siblings must remain hidden.
    for (const item of catalogue.nodes) if (!visibleById.get(item.id)) next.add(item.id)
    for (const id of navigationDescendantIds(node)) {
      if (show) next.delete(id)
      else next.add(id)
    }
    const ancestors = catalogue.parents.get(node.id) || []
    if (show) ancestors.forEach(id => next.delete(id))
    for (const id of [...ancestors].reverse()) {
      const parent = catalogue.byId.get(id)
      if (parent?.children?.every(child => !navigationIsVisible([...next], child.id))) next.add(id)
      else next.delete(id)
    }
    onChange([...next])
  }
  const setAll = (show: boolean) => {
    if (disabled) return
    // Preserve IDs saved by a newer catalogue that this UI cannot display.
    const next = new Set(hiddenIds.filter(id => !catalogue.allIds.has(id)))
    if (!show) catalogue.allIds.forEach(id => next.add(id))
    onChange([...next])
  }
  const renderNode = (node: NavigationVisibilityNode, isModule = false): ReactNode => {
    const children = node.children || []
    const hasChildren = children.length > 0
    const count = counts.get(node.id) || { shown: 0, total: 0 }
    const isVisible = visibleById.get(node.id)
    const checked = hasChildren ? count.total > 0 && count.shown === count.total && isVisible : isVisible
    const partial = hasChildren && count.shown > 0 && !checked
    const isOpen = expanded.has(node.id)
    return <section key={node.id} className={`navigation-visibility-node${isModule ? ' is-module' : hasChildren ? ' is-group' : ' is-leaf'}${checked ? ' is-visible' : ''}${partial ? ' is-partial' : ''}`}>
      <div className="navigation-visibility-node-header">
        <Checkbox disabled={disabled} checked={checked} indeterminate={partial} aria-label={`Show ${node.label}`} onChange={event => toggle(node, event.target.checked)}>
          <span>{node.label}</span>
        </Checkbox>
        {hasChildren && <>
          <span className="navigation-visibility-count" aria-label={`${count.shown} of ${count.total} visible`}>{count.shown}/{count.total}</span>
          <button className="navigation-visibility-expand" type="button" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.label}`} aria-expanded={isOpen} onClick={() => toggleExpanded(node.id)}>
            <DownOutlined rotate={isOpen ? 0 : -90} />
          </button>
        </>}
      </div>
      {hasChildren && isOpen && <div className="navigation-visibility-children">{children.map(child => renderNode(child))}</div>}
    </section>
  }
  return <section className="navigation-visibility-grid" aria-label="Module and menu visibility">
    <header className="navigation-visibility-toolbar">
      <div><strong><UnorderedListOutlined /> Module &amp; menu visibility</strong><span>{visibleMenus} of {catalogue.leaves.length} menus visible</span></div>
      <div className="navigation-visibility-toolbar-actions">
        <Button size="small" icon={<EyeOutlined />} disabled={disabled} onClick={() => setAll(true)}>Show all</Button>
        <Button size="small" icon={<EyeInvisibleOutlined />} disabled={disabled} onClick={() => setAll(false)}>Hide all</Button>
        <Button size="small" onClick={() => setExpanded(new Set(allExpanded ? [] : catalogue.branchIds))}>{allExpanded ? 'Collapse all' : 'Expand all'}</Button>
      </div>
    </header>
    <p className="navigation-visibility-help">Tick a module, menu or submenu to show it. Permissions still control access. Users with multiple configured roles see their combined visible menus.</p>
    <div className="navigation-visibility-modules">{navigationVisibilityModules.map(node => renderNode(node, true))}</div>
  </section>
}
