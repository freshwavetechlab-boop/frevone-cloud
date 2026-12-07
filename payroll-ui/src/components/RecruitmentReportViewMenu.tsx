import { useContext } from 'react'
import { RecruitmentViewContext } from '../hooks/useRecruitmentPreferences'
import ViewMenu from './ViewMenu'

// Keep the shared layout preference beside the report's search and filters.
export default function RecruitmentReportViewMenu() {
  const context = useContext(RecruitmentViewContext)
  if (!context?.onViewChange || context.pipelineDisplay) return null
  return <ViewMenu aria-label="Recruitment display view" value={context.view} onChange={context.onViewChange}
    options={[{ value: 'Cards', label: 'Card view' }, { value: 'Table', label: 'Table view' }]} />
}
