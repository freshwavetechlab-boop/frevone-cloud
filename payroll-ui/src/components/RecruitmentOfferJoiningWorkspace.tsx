import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Modal, Segmented, Space, Tag } from 'antd'
import { CheckOutlined, ImportOutlined, MailOutlined, ReloadOutlined } from '@ant-design/icons'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuthSession } from './AuthGate'
import { releasedForEmployeeMaster, saveOnboardingSelection } from '../utils/employeeOnboardingSelection'
import DataTable, { type Column } from './DataTable'
import RecruitmentOfferDeleteAction from './RecruitmentOfferDeleteAction'
import { canHardDeleteRecruitmentOffers } from '../utils/recruitmentOfferDeletion'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { useRecruitmentPreference } from '../hooks/useRecruitmentPreferences'
import { acceptRecruitmentJoiningOffers, getRecruitmentJoiningCandidates, type RecruitmentJoiningAcceptResult, type RecruitmentJoiningCandidate } from '../services/recruitmentJoiningService'
import { joiningAcceptanceSelection, joiningRecords, releasedJoiningRecords, type JoiningRecord } from '../utils/recruitmentJoiningSelection'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import TalentAcquisitionEmployeeImport from './TalentAcquisitionEmployeeImport'
import './RecruitmentOfferJoiningWorkspace.css'

const date = (value: string) => value ? value.slice(0, 10) : '—'
const columns: Column<JoiningRecord>[] = [
  { key: 'candidateName', label: 'Candidate', wrap: true },
  { key: 'candidateCode', label: 'Candidate code' },
  { key: 'clientName', label: 'Client', wrap: true },
  { key: 'positionTitle', label: 'Job', wrap: true },
  { key: 'jobLocation', label: 'Location', wrap: true },
  { key: 'proposedJoiningDate', label: 'Joining date', render: row => date(row.proposedJoiningDate) },
  { key: 'sourceType', label: 'Offer source', render: row => row.sourceType === 'Roster' ? 'Document roster' : 'Talent Acquisition' },
  { key: 'offerStatus', label: 'Offer status', value: row => row.sourceType === 'Roster' && row.offerStatus === 'Released' ? 'Awaiting acceptance' : row.offerStatus },
  { key: 'importStatus', label: 'Employee Master', render: row => <Tag color={row.importStatus === 'Imported' ? 'green' : row.importStatus === 'Review' ? 'orange' : 'blue'}>{row.importStatus === 'Imported' ? 'Already imported' : row.importStatus === 'Ready' ? 'Ready to import' : row.importStatus}</Tag> },
  { key: 'employeeCode', label: 'Employee code' },
  { key: 'issue', label: 'Details', wrap: true },
]

export default function RecruitmentOfferJoiningWorkspace({ clientId, offers, offerCount = 0, onChanged, canAccept, onOpenMailbox }: { clientId: number; offers: ReactNode | ((records: JoiningRecord[], loading: boolean) => ReactNode); offerCount?: number; onChanged: () => Promise<void>; canAccept: boolean; onOpenMailbox?: (row: JoiningRecord) => void }) {
  const session = useAuthSession(), navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedEmployeeId = Number(searchParams.get('employeeId'))
  const linkedEmployeeId = searchParams.get('source') === 'employee-links' && Number.isSafeInteger(requestedEmployeeId) && requestedEmployeeId > 0 && Number(searchParams.get('clientId')) === clientId ? requestedEmployeeId : 0
  const clearEmployeeLink = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('employeeId'); next.delete('employeeLink'); next.delete('source')
    setSearchParams(next, { replace: true })
  }
  const canHardDelete = canHardDeleteRecruitmentOffers(session?.user)
  const canImport = session?.user.permissions.some(permission => ['employees.manage', 'settings.manage'].includes(permission)) || false
  const [pane, setPane] = useRecruitmentPreference('offerJoiningPane', 'offers')
  const [selected, setSelected] = useRecruitmentPreference<string[]>(`offerAcceptanceSelection:${clientId}`, [])
  const [rows, setRows] = useState<RecruitmentJoiningCandidate[]>([]), [visible, setVisible] = useState<string[]>([])
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [result, setResult] = useState<RecruitmentJoiningAcceptResult | null>(null)
  const [agenticAcceptance, setAgenticAcceptance] = useState<JoiningRecord | null>(null)
  const [agenticBulkAcceptance, setAgenticBulkAcceptance] = useState(false)
  const [agenticImport, setAgenticImport] = useState<{ request: number; rowKeys: string[] } | null>(null)
  const activeScope = useRef(clientId)
  activeScope.current = clientId
  const generation = useRef(0), accepting = useRef(false)
  const refresh = useCallback(async () => {
    if (!clientId) { setRows([]); setLoading(false); return }
    const token = ++generation.current; setLoading(true)
    try {
      const response = await getRecruitmentJoiningCandidates(clientId)
      if (token !== generation.current) return
      if (response.ok) { setRows(response.data || []); setError('') }
      else setError(response.error || 'Unable to load released offers and joining candidates.')
    } catch { if (token === generation.current) setError('Unable to load released offers and joining candidates.') }
    finally { if (token === generation.current) setLoading(false) }
  }, [clientId])
  useEffect(() => { void refresh(); return () => { generation.current++ } }, [refresh])
  useEffect(() => {
    const changed = () => { void refresh() }
    window.addEventListener('recruitment:roster-changed', changed)
    window.addEventListener('employees:changed', changed)
    window.addEventListener('focus', changed)
    return () => { window.removeEventListener('recruitment:roster-changed', changed); window.removeEventListener('employees:changed', changed); window.removeEventListener('focus', changed) }
  }, [refresh])
  const records = useMemo(() => joiningRecords(rows, clientId).filter(row => !linkedEmployeeId || Number(row.employeeId) === linkedEmployeeId), [rows, clientId, linkedEmployeeId])
  const released = useMemo(() => releasedJoiningRecords(records), [records])
  const joining = useMemo(() => linkedEmployeeId ? records : records.filter(row => row.acceptanceRecorded || row.importStatus === 'Imported'), [records, linkedEmployeeId])
  const selection = useMemo(() => joiningAcceptanceSelection(records, selected, visible, clientId), [records, selected, visible, clientId])
  const selectedCount = selection.offerIds.length + selection.rosterRowIds.length
  const paneRecords = linkedEmployeeId || pane === 'joining' ? joining : released
  const importSelection = paneRecords.filter(row => selected.includes(row.id) && visible.includes(row.id) && releasedForEmployeeMaster(row, clientId))
  const joiningTask = useRecruitmentAgenticTask({
    id: 'joining', clientId, ready: canAccept && !!clientId && !loading && !busy,
    run: async context => {
      if (!canAccept || busy || context.clientId !== clientId) return
      // Read the same joining list again before proposing a candidate. A stale
      // table selection must never record acceptance for another offer/client.
      const response = await getRecruitmentJoiningCandidates(clientId)
      if (activeScope.current !== clientId) return
      if (!response.ok) throw new Error(response.error || 'Unable to load the latest joining candidates. Please retry.')
      const candidates = releasedJoiningRecords(joiningRecords(response.data || [], clientId))
      if (!candidates.length) throw new Error('No released offer is waiting for acceptance. Release an offer first, or continue to onboarding for an accepted candidate.')
      const mode = await joiningTask.choose({
        title: 'Would you like to record one acceptance or review a bulk selection?',
        choices: [{ value: 'single', label: 'One candidate' }, { value: 'bulk', label: `Bulk selection (${candidates.length} released offers)` }], initialValue: 'single',
      })
      if (mode == null || activeScope.current !== clientId) return
      if (mode === 'bulk') {
        setRows(response.data || []); setSelected([]); setPane('released'); setVisible([]); setError(''); setResult(null); setAgenticBulkAcceptance(true)
        return
      }
      const suggested = candidates.find(row => context.rosterId && row.sourceType === 'Roster' && (row.rosterRowId || row.sourceId) === context.rosterId)
        || candidates.find(row => context.offerId && row.sourceType === 'Offer' && row.offerId === context.offerId)
        || candidates.find(row => context.applicationId && row.applicationId === context.applicationId)
      const value = await joiningTask.choose({
        title: 'Whose offer acceptance would you like to record?',
        description: 'Choose a released offer, then confirm that the candidate has accepted it.',
        choices: candidates.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.offerNumber || row.candidateCode}`, description: `${row.positionTitle} · ${row.jobLocation} · ${row.offerStatus}` })),
        initialValue: suggested?.id,
      })
      if (value == null || activeScope.current !== clientId) return
      const row = candidates.find(item => item.id === value)
      if (!row) return
      setSelected([row.id]); setPane('released'); setVisible([]); setError(''); setAgenticAcceptance(row)
    },
  })
  useEffect(() => {
    if (!joiningTask.active || !canAccept) { setAgenticAcceptance(null); setAgenticBulkAcceptance(false) }
  }, [joiningTask.active, canAccept, clientId])
  const rosterOnboardingTask = useRecruitmentAgenticTask({
    id: 'roster-onboarding', clientId, enabled: canImport, ready: !!clientId && !loading && !busy,
    run: async context => {
      if (!canImport || context.clientId !== clientId) return
      const response = await getRecruitmentJoiningCandidates(clientId, true)
      if (activeScope.current !== clientId) return
      if (!response.ok) throw new Error(response.error || 'Unable to load released employee-list offers. Please retry.')
      const candidates = joiningRecords(response.data || [], clientId).filter(row => releasedForEmployeeMaster(row, clientId) && row.importStatus === 'Ready')
      if (!candidates.length) throw new Error('No current released offers are ready for Employee Master import.')
      const preferred = candidates.find(row => context.rosterId && row.sourceType === 'Roster' && (row.rosterRowId || row.sourceId) === context.rosterId)
        || candidates.find(row => context.offerId && row.sourceType === 'Offer' && row.offerId === context.offerId)
      const chosen = await rosterOnboardingTask.choose({
        title: 'Which released employee list would you like to onboard?',
        description: 'Review the selected offer in the existing Employee Master import. You can adjust the selection there before importing.',
        choices: [{ value: 'all', label: `Review all ready offers (${candidates.length})` }, ...candidates.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.offerNumber || row.candidateCode}`, description: row.jobLocation }))],
        initialValue: preferred?.id,
      })
      if (chosen == null || activeScope.current !== clientId) return
      const keys = chosen === 'all' ? candidates.map(row => row.id) : candidates.filter(row => row.id === chosen).map(row => row.id)
      if (!keys.length) throw new Error('No current released offers are ready for Employee Master import.')
      setAgenticImport(current => ({ request: (current?.request || 0) + 1, rowKeys: keys }))
    },
  })
  useEffect(() => { if (!rosterOnboardingTask.active) setAgenticImport(null) }, [rosterOnboardingTask.active, clientId])
  const importIntoMaster = () => {
    if (!clientId || !canImport || !importSelection.length) return
    saveOnboardingSelection(sessionStorage, session?.user.id || 0, clientId, 'offers', importSelection.map(row => row.id))
    navigate(`/employees/master?clientId=${clientId}&source=talent-acquisition`)
  }
  const visibleChanged = useCallback((current: JoiningRecord[]) => setVisible(previous => {
    const next = current.map(row => row.id)
    return previous.length === next.length && previous.every((id, i) => id === next[i]) ? previous : next
  }), [])
  const deleteAction = (row: JoiningRecord) => <RecruitmentOfferDeleteAction target={{ sourceType: row.sourceType, sourceId: row.sourceType === 'Roster' ? row.rosterRowId || row.sourceId : row.offerId, clientId: row.clientId }} name={row.candidateName} reference={row.offerNumber || row.candidateCode} disabled={busy} onBusyChange={setBusy} onDeleted={async () => { setSelected(current => current.filter(id => id !== row.id)); await Promise.all([refresh(), onChanged()]) }} />
  const rowActions = onOpenMailbox || canHardDelete ? (row: JoiningRecord) => <Space wrap>
    {onOpenMailbox && <Button size="small" icon={<MailOutlined />} disabled={busy} onClick={() => onOpenMailbox(row)}>Mailbox</Button>}
    {canHardDelete && deleteAction(row)}
  </Space> : undefined
  const accept = async (chosen = selection) => {
    if (accepting.current || busy || !(chosen.offerIds.length + chosen.rosterRowIds.length) || !canAccept || chosen.clientId !== clientId) return
    accepting.current = true
    const token = generation.current
    setBusy(true); setError(''); setResult(null)
    try {
      const response = await acceptRecruitmentJoiningOffers(chosen)
      if (token !== generation.current) return
      if (!response.ok || !response.data) { setError(response.error || 'Unable to record the selected acceptances.'); return }
      setResult(response.data)
      const submitted = new Set([...chosen.offerIds.map(id => `offer:${id}`), ...chosen.rosterRowIds.map(id => `roster:${id}`)])
      const review = new Set(response.data.items.filter(row => row.status === 'Review').map(row => row.rowKey || (row.sourceType === 'Roster' ? `roster:${row.sourceId}` : `offer:${row.offerId}`)))
      setSelected(current => current.filter(id => !submitted.has(id) || review.has(id)))
      if (response.data.accepted + response.data.alreadyAccepted > 0) setPane('joining')
      if (agenticAcceptance && joiningTask.active) {
        const accepted = response.data.items.find(item => (item.rowKey || (item.sourceType === 'Roster' ? `roster:${item.sourceId}` : `offer:${item.offerId}`)) === agenticAcceptance.id && item.status !== 'Review')
        if (accepted) {
          setAgenticAcceptance(null)
          joiningTask.complete(`Acceptance recorded for ${agenticAcceptance.candidateName}.`, {
            candidateId: agenticAcceptance.candidateId, applicationId: agenticAcceptance.applicationId,
            ...(agenticAcceptance.sourceType === 'Roster' ? { rosterId: agenticAcceptance.rosterRowId || agenticAcceptance.sourceId } : { offerId: agenticAcceptance.offerId }),
          })
        }
      }
      if (agenticBulkAcceptance && joiningTask.active && !response.data.review) {
        const accepted = response.data.items.filter(item => submitted.has(item.rowKey || (item.sourceType === 'Roster' ? `roster:${item.sourceId}` : `offer:${item.offerId}`)) && item.status !== 'Review')
        if (accepted.length) {
          setAgenticBulkAcceptance(false)
          joiningTask.complete(`${response.data.accepted} acceptances recorded · ${response.data.alreadyAccepted} already recorded.`)
        }
      }
      await Promise.all([refresh(), onChanged()])
    } catch { setError('Unable to record the selected acceptances. Refresh to check their latest status before retrying.') }
    finally { accepting.current = false; setBusy(false) }
  }
  const currentPane = linkedEmployeeId ? 'joining' : ['offers', 'released', 'joining'].includes(pane) ? pane : 'offers'
  return <section className="recruitment-offer-joining-workspace">
    <PageHeaderPortal slot="recruitment-page-controls"><Space wrap>
      {currentPane !== 'offers' && canImport && <Button type="primary" icon={<ImportOutlined />} disabled={!importSelection.length || loading || busy} onClick={importIntoMaster}>Import selected into Employee Master ({importSelection.length})</Button>}
      {currentPane === 'released' && canAccept && <Button icon={<CheckOutlined />} disabled={!selectedCount || loading} loading={busy} onClick={() => void accept()}>Mark selected accepted ({selectedCount})</Button>}
      <Button icon={<ReloadOutlined />} disabled={busy} loading={loading} onClick={() => void Promise.all([refresh(), onChanged()])}>Refresh</Button>
    </Space></PageHeaderPortal>
    <Segmented className="recruitment-offer-joining-tabs" aria-label="Offer and joining lists" value={currentPane} disabled={busy} options={[
      { value: 'offers', label: `All offers (${offerCount + new Set(records.filter(row => row.sourceType === 'Roster').map(row => row.id)).size})` }, { value: 'released', label: `Awaiting acceptance (${released.length})` }, { value: 'joining', label: `Selected for joining (${joining.length})` },
    ]} onChange={value => { if (linkedEmployeeId) clearEmployeeLink(); setPane(String(value)); setVisible([]) }} />
    {!!linkedEmployeeId && <Alert type="info" showIcon message={`Linked offers for employee #${linkedEmployeeId}`} action={<Button size="small" onClick={clearEmployeeLink}>Show all offers</Button>} />}
    {error && <Alert type="error" showIcon message={error} />}
    {!clientId && currentPane !== 'offers' && <Alert type="info" showIcon message="Select a client to review released letters and joining candidates." />}
    {!clientId && currentPane === 'offers' && <Alert type="info" showIcon message="Select a client to include Employee List offer letters alongside pipeline offers." />}
    {agenticBulkAcceptance && joiningTask.active && <Alert type="info" showIcon message="Review bulk offer acceptance" description="Select the released offers below, or use Select all shown. Mark selected accepted records only those you confirm; unselected offers remain unchanged." action={<Button disabled={busy} onClick={() => { setAgenticBulkAcceptance(false); joiningTask.cancel() }}>Return to agent</Button>} />}
    {result && <Alert type={result.review ? 'warning' : 'success'} showIcon closable onClose={() => setResult(null)} message={`${result.accepted} accepted · ${result.alreadyAccepted} already recorded · ${result.review} need review`} description={result.review ? result.items.filter(item => item.status === 'Review').map((item, index) => <div key={index}>{item.candidateName || 'Candidate'}: {item.message}</div>) : undefined} />}
    <Modal open={!!agenticAcceptance} title="Record candidate acceptance" okText="Confirm acceptance" confirmLoading={busy} okButtonProps={{ disabled: !canAccept || busy }} closable={!busy} maskClosable={false} cancelButtonProps={{ disabled: busy }} onCancel={() => { if (!busy) { setAgenticAcceptance(null); joiningTask.cancel() } }} onOk={() => {
      if (agenticAcceptance) void accept(joiningAcceptanceSelection([agenticAcceptance], [agenticAcceptance.id], [agenticAcceptance.id], clientId))
    }}>
      {agenticAcceptance && <Space direction="vertical"><strong>{agenticAcceptance.candidateName}</strong><span>{agenticAcceptance.offerNumber || agenticAcceptance.candidateCode} · {agenticAcceptance.positionTitle}</span><span>{agenticAcceptance.jobLocation} · Joining {date(agenticAcceptance.proposedJoiningDate)}</span><Alert type="info" showIcon message="Confirm only after the candidate has accepted this offer." />{error && <Alert type="error" showIcon message={error} />}</Space>}
    </Modal>
    {agenticImport && rosterOnboardingTask.active && <TalentAcquisitionEmployeeImport clientId={clientId} clientName={records[0]?.clientName || 'Selected client'} launch={agenticImport} showLauncher={false}
      onClosed={() => { setAgenticImport(null); rosterOnboardingTask.cancel() }}
      onImported={async () => { await Promise.all([refresh(), onChanged()]); window.dispatchEvent(new Event('employees:changed')) }}
      onImportResult={imported => {
        const successful = imported.items.filter(item => item.status !== 'Review' && Number(item.employeeId) > 0)
        if (successful.length && !imported.review) {
          setAgenticImport(null)
          rosterOnboardingTask.complete(`${imported.imported} employees imported · ${imported.alreadyImported} already linked.`)
        }
      }} />}
    {currentPane === 'offers' ? typeof offers === 'function' ? offers(records, loading) : offers : <>
      {currentPane === 'released' ? <>
        <div className="recruitment-offer-joining-toolbar"><span>Record acceptance or import candidates into Employee Master for ESS.</span><Button size="small" disabled={busy || loading || !visible.length || !(canAccept || canImport)} onClick={() => setSelected(current => [...new Set([...current, ...visible])])}>Select all shown</Button><Button size="small" disabled={busy || !selected.length} onClick={() => setSelected([])}>Clear selection</Button></div>
        <DataTable key={`released:${clientId}`} rows={released} columns={columns} actions={rowActions} title="Offers awaiting acceptance" rowLabel="offers" fillHeight loading={loading} onVisibleRowsChange={visibleChanged} exportFileName="offers-awaiting-acceptance" rowSelection={{ selectedRowKeys: selected, onChange: keys => setSelected(keys.map(String)), getCheckboxProps: () => ({ disabled: busy || !(canAccept || canImport) }) }} emptyText="No offers are waiting for acceptance." />
      </> : <>
        <div className="recruitment-offer-joining-toolbar"><span>Select joining candidates to import into Employee Master. Already imported employees stay linked.</span><Button size="small" disabled={busy || loading || !canImport || !visible.length} onClick={() => setSelected(current => [...new Set([...current, ...visible.filter(id => joining.some(row => row.id === id && releasedForEmployeeMaster(row, clientId)))])])}>Select all shown</Button><Button size="small" disabled={busy || !selected.length} onClick={() => setSelected([])}>Clear selection</Button></div>
        <DataTable key={`joining:${clientId}:${linkedEmployeeId}`} rows={joining} columns={columns} actions={rowActions} title={linkedEmployeeId ? 'Linked offer letters' : 'Selected for joining'} rowLabel="candidates" fillHeight loading={loading} onVisibleRowsChange={visibleChanged} exportFileName="selected-for-joining" rowSelection={canImport ? { selectedRowKeys: selected, onChange: keys => setSelected(keys.map(String)), getCheckboxProps: row => ({ disabled: busy || !releasedForEmployeeMaster(row, clientId) }) } : undefined} emptyText={linkedEmployeeId ? 'No visible linked offer was found for this employee. Refresh to check the latest links.' : 'Accepted candidates will appear here after their offers are confirmed.'} />
      </>}
    </>}
  </section>
}
