import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Tag } from 'antd'
import { CheckCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
import DataTable from './DataTable'
import {
  completeImportedJourneys, previewImportedJourneys, type ImportedJourneyItem,
  type ImportedJourneyPreview, type ImportedJourneyResult,
} from '../services/recruitmentImportedJourneyService'
import './RecruitmentImportedJourneys.css'

const rowKey = (row: ImportedJourneyItem) => `${row.sourceType}:${row.sourceId}`
type Filter = 'Ready' | 'Already completed' | 'Review' | 'All'

export default function RecruitmentImportedJourneys({ clientId, workLocationId = 0, onCompleted }: {
  clientId: number; workLocationId?: number; onCompleted?: () => void | Promise<void>
}) {
  const session = useAuthSession()
  const allowed = hasRecruitmentPermission(session?.user, 'recruitment.manage')
  const scope = `${session?.user.id}:${clientId}:${workLocationId}`
  const [openScope, setOpenScope] = useState('')
  const [preview, setPreview] = useState<ImportedJourneyPreview | null>(null)
  const [result, setResult] = useState<ImportedJourneyResult | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [filter, setFilter] = useState<Filter>('Ready')
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const generation = useRef(0), applyPending = useRef(false), activeScope = useRef(scope)
  activeScope.current = scope
  const open = allowed && openScope === scope
  useEffect(() => { ++generation.current; setOpenScope(''); setPreview(null); setResult(null); setSelected([]); setLoading(false); setSaving(false); setError('') }, [scope, allowed])
  const load = async () => {
    const token = ++generation.current, requestedScope = scope
    setLoading(true); setError(''); setPreview(null); setSelected([])
    try {
      const response = await previewImportedJourneys({ clientId, workLocationId })
      if (token !== generation.current || activeScope.current !== requestedScope) return
      if (!response.ok || !response.data) { setError(response.error || 'Imported journeys could not be reviewed.'); return }
      setPreview(response.data)
      setSelected(response.data.items.filter(row => row.status === 'Ready').map(rowKey))
      setFilter(response.data.ready ? 'Ready' : response.data.review ? 'Review' : 'All')
    } catch { if (token === generation.current) setError('Imported journeys could not be reviewed. Retry to check the latest offers.') }
    finally { if (token === generation.current) setLoading(false) }
  }
  const close = () => { if (!applyPending.current) { ++generation.current; setOpenScope(''); setLoading(false) } }
  const apply = async () => {
    const items = preview?.items.filter(row => row.status === 'Ready' && selected.includes(rowKey(row))) || []
    if (!preview || !items.length || applyPending.current) return
    applyPending.current = true
    const requestedScope = scope, token = generation.current
    setSaving(true); setError('')
    try {
      const response = await completeImportedJourneys({ clientId, workLocationId }, preview.previewToken,
        items.map(({ sourceType, sourceId, revision }) => ({ sourceType, sourceId, revision })))
      if (activeScope.current !== requestedScope || token !== generation.current) return
      if (!response.ok || !response.data) {
        setPreview(null); setSelected([])
        setError(response.error || 'The request did not complete. Refresh the preview before retrying; completed rows will stay completed.')
        return
      }
      setResult(response.data); setPreview(null); setSelected([]); setFilter('All')
      window.dispatchEvent(new Event('recruitment:roster-changed'))
      try { await onCompleted?.() }
      catch { if (activeScope.current === requestedScope) setError('Journey history was saved. Refresh the pipeline to load the updated records.') }
    } catch {
      if (activeScope.current === requestedScope) {
        setPreview(null); setSelected([])
        setError('The result could not be confirmed. Refresh the preview before retrying; completed rows will stay completed.')
      }
    } finally { applyPending.current = false; if (activeScope.current === requestedScope) setSaving(false) }
  }
  if (!allowed) return null
  const rows = result?.items || preview?.items || []
  const visible = rows.filter(row => filter === 'All' || row.status === filter || filter === 'Already completed' && row.status === 'Completed')
  const ready = preview?.items.filter(row => row.status === 'Ready') || []
  const selectedCount = ready.filter(row => selected.includes(rowKey(row))).length
  const counts: { key: Filter; label: string; count: number }[] = [
    { key: 'Ready', label: 'Ready', count: preview?.ready || 0 },
    { key: 'Already completed', label: result ? 'Completed / already recorded' : 'Already recorded', count: result ? result.completed + result.alreadyCompleted : preview?.alreadyCompleted || 0 },
    { key: 'Review', label: 'Needs review', count: result?.review ?? preview?.review ?? 0 },
    { key: 'All', label: 'All', count: rows.length },
  ]
  return <>
    <Button icon={<CheckCircleOutlined />} disabled={!clientId} title={!clientId ? 'Select a client first' : 'Complete missing journey history for already issued offers'}
      onClick={() => { setOpenScope(scope); setResult(null); void load() }}>Complete imported journeys</Button>
    <Drawer open={open} title="Complete imported offer journeys" width="min(1120px, 98vw)" className="recruitment-imported-journeys"
      onClose={close} closable={!saving} maskClosable={!saving} destroyOnClose
      footer={<Space wrap><Button disabled={saving} onClick={close}>Close</Button>
        <Button icon={<ReloadOutlined />} disabled={saving} loading={loading} onClick={() => { setResult(null); void load() }}>Refresh preview</Button>
        <Button type="primary" icon={<CheckCircleOutlined />} loading={saving} disabled={!selectedCount || loading} onClick={() => void apply()}>Complete selected ({selectedCount})</Button></Space>}>
      <Alert type="info" showIcon message="Already issued offers only" description="Missing earlier stages are recorded as completed via bulk offer import. Existing interviews, scores, signatures and approvals stay unchanged. Job or application matches needing review are listed below." />
      {error && <Alert type="error" showIcon message={error} />}
      {result && <Alert type={result.review ? 'warning' : 'success'} showIcon message={`${result.completed} completed · ${result.alreadyCompleted} already recorded · ${result.review} need review`} />}
      <div className="imported-journey-counts" role="group" aria-label="Imported journey review filters">{counts.map(item => <button key={item.key} type="button" aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}><b>{item.count}</b><span>{item.label}</span></button>)}</div>
      {!!ready.length && <Space wrap><Button size="small" disabled={saving || loading} onClick={() => setSelected(ready.map(rowKey))}>Select all ready</Button><Button size="small" disabled={saving || loading || !selected.length} onClick={() => setSelected([])}>Clear selection</Button></Space>}
      <DataTable rows={visible} getRowId={rowKey} fillHeight loading={loading} title="Imported offer journeys" rowLabel="candidates" exportFileName="imported-offer-journeys"
        emptyText={loading ? 'Reviewing issued offers…' : 'No issued offers in this category.'}
        rowSelection={preview ? { selectedRowKeys: selected, onChange: keys => setSelected(keys.map(String)), getCheckboxProps: row => ({ disabled: saving || row.status !== 'Ready' }) } : undefined}
        columns={[
          { key: 'candidateName', label: 'Candidate', width: '190px', wrap: true, render: row => <div><strong>{row.candidateName}</strong><div>{row.candidateCode}</div></div> },
          { key: 'offerNumber', label: 'Offer', width: '180px', wrap: true },
          { key: 'positionTitle', label: 'Job / application', width: '200px', wrap: true, render: row => <div>{row.positionTitle || 'Not linked'}{row.applicationId ? <small>Application #{row.applicationId}</small> : null}</div> },
          { key: 'missingStages', label: 'Stages to complete', width: '240px', wrap: true, value: row => row.missingStages.map(stage => stage.name).join(', '), render: row => <Space size={[4, 4]} wrap>{row.missingStages.map(stage => <Tag key={stage.id}>{stage.name}</Tag>)}</Space> },
          { key: 'status', label: 'Status', width: '140px', render: row => <Tag color={row.status === 'Ready' ? 'blue' : row.status === 'Review' ? 'orange' : 'green'}>{row.status}</Tag> },
          { key: 'message', label: 'Details', width: '270px', wrap: true },
        ]} />
    </Drawer>
  </>
}
