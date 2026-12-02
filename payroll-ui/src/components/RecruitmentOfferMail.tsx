import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Alert, Button, Drawer, Select, Space, Switch, Tag } from 'antd'
import DataTable from './DataTable'
import BulkMailProgress from './BulkMailProgress'
import { previewOfferMail, sendOfferMail, type OfferDocumentRequestSelection, type OfferMailItem, type OfferMailJob } from '../services/recruitmentOfferMailService'
import { useOfferDocumentRequests } from '../hooks/useOfferDocumentRequests'
import OfferDocumentRequestFields from './OfferDocumentRequestFields'
import { useRecruitmentMailComposer } from '../hooks/useRecruitmentMailComposer'
import RecruitmentMailComposerFields from './RecruitmentMailComposerFields'
import RecruitmentMailConversation from './RecruitmentMailConversation'
import { getRosterSigningAsset, rosterOfferPreviewPath } from '../services/recruitmentDocumentService'
import OfferLetterPreview from './OfferLetterPreview'
import './RecruitmentOfferMail.css'

export function OfferMailProgress({ jobs, loading, error, onRefresh, onRetry }: { jobs: OfferMailJob[]; loading: boolean; error: string; onRefresh: () => void; onRetry: (ids: number[]) => void }) {
  const location = useLocation()
  const [selectedId, setSelectedId] = useState(new URLSearchParams(window.location.search).get('mailJobId') || '')
  const [expanded, setExpanded] = useState(false), [filter, setFilter] = useState('All')
  const [conversationId, setConversationId] = useState<number | null>(null)
  useEffect(() => {
    const requestedId = new URLSearchParams(location.search).get('mailJobId')
    if (requestedId) { setSelectedId(requestedId); setFilter('All'); setExpanded(true) }
  }, [location.search, location.key])
  const job = jobs.find(item => item.id === selectedId) || jobs[0]
  return <><BulkMailProgress jobs={jobs} selectedId={selectedId} onSelect={setSelectedId} loading={loading} error={error} onRefresh={onRefresh} documentLabel="letters" documentPlural="offer letters" expanded={false} onToggle={() => setExpanded(true)} />
    <Drawer open={expanded && !!job} title="Offer email progress" className="document-roster-mail-history" width="min(1200px, 98vw)" onClose={() => setExpanded(false)} footer={<Button onClick={() => setExpanded(false)}>Close</Button>}>
      <BulkMailProgress jobs={jobs} selectedId={selectedId} onSelect={setSelectedId} loading={loading} error={error} onRefresh={onRefresh} documentLabel="letters" documentPlural="offer letters" />
      {job && <><Space wrap><Select aria-label="Offer email status filter" value={filter} onChange={setFilter} options={['All', 'Sent', 'Queued', 'Failed', 'Missing email', 'Not released', 'Skipped', 'Unknown'].map(value => ({ value, label: value }))} /><Button disabled={!job.items.some(item => item.status === 'Failed')} onClick={() => { setExpanded(false); onRetry(job.items.filter(item => item.status === 'Failed').map(item => item.rosterId)) }}>Retry failed</Button></Space><OfferMailTable rows={job.items.filter(item => filter === 'All' || item.status === filter)} onConversation={setConversationId} /></>}
    </Drawer>
    {job && conversationId && <RecruitmentMailConversation key={`${job.clientId}:${conversationId}`} clientId={job.clientId} sourceId={conversationId} onClose={() => setConversationId(null)} />}
  </>
}

export default function RecruitmentOfferMail({ clientId, ids, retryFailed, sendUpdated = false, onClose, onQueued }: { clientId: number; ids: number[]; retryFailed: boolean; sendUpdated?: boolean; onClose: () => void; onQueued: (job: OfferMailJob) => void }) {
  const [items, setItems] = useState<OfferMailItem[]>([]), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const documents = useOfferDocumentRequests(clientId)
  const composer = useRecruitmentMailComposer(clientId, `roster:${ids.join(',')}:${retryFailed}`)
  const [conversationId, setConversationId] = useState<number | null>(null)
  const [previewItem, setPreviewItem] = useState<OfferMailItem | null>(null)
  const [locked, setLocked] = useState(false)
  const [signatureLoaded, setSignatureLoaded] = useState(false), [applySignature, setApplySignature] = useState(false), [hasSignature, setHasSignature] = useState(false), [checkVersion, setCheckVersion] = useState(0)
  const documentSnapshot = useRef<OfferDocumentRequestSelection[] | null>(null)
  const sendSnapshot = useRef<{ ids: number[]; items: OfferMailItem[]; applySignature: boolean } | null>(null)
  // Reuse this id after an uncertain response: retrying cannot create two sends.
  const requestId = useRef(crypto.randomUUID())
  const sending = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let active = true
    setSignatureLoaded(false); setLoading(true); setError(''); setItems([])
    void getRosterSigningAsset(clientId).then(result => {
      if (!active) return
      if (!result.ok) { setError(result.error || 'Unable to check the saved signature. Retry before emailing.'); setLoading(false); return }
      setHasSignature(result.data.available); setApplySignature(result.data.available); setSignatureLoaded(true)
    }).catch(() => { if (active) { setError('Unable to check the saved signature. Retry before emailing.'); setLoading(false) } })
    return () => { active = false }
  }, [clientId, checkVersion])
  useEffect(() => {
    if (!signatureLoaded) return
    let active = true
    setLoading(true); setItems([]); setError('')
    void previewOfferMail(clientId, ids, retryFailed, { releaseBeforeSend: true, applySignature, sendUpdated }).then(result => {
      if (!active) return
      const next = result.data?.items
      if (!result.ok || !Array.isArray(next) || next.length !== ids.length || new Set(next.map(item => item.rosterId)).size !== ids.length || next.some(item => !ids.includes(item.rosterId) || item.status === 'Ready' && !item.revision)) { setError(result.error || 'The offer details could not be verified. Refresh and review before sending.'); return }
      setItems(next)
    }).catch(() => { if (active) setError('Unable to check the selected offers. Retry before sending.') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [clientId, ids, retryFailed, signatureLoaded, applySignature, checkVersion, sendUpdated])
  const readyItems = items.filter(item => item.status === 'Ready')
  const readyCount = readyItems.length
  const send = async () => {
    if (sending.current || busy || loading || !signatureLoaded || !readyCount || items.length !== ids.length) return
    if (!documents.ready && !documentSnapshot.current) { setError(documents.error || 'Select at least one document before emailing the offer letters.'); return }
    const compose = composer.capture()
    if (!compose) { setError(composer.error || composer.validationError || 'Wait for the email composer and attachments to finish loading.'); return }
    documentSnapshot.current ??= documents.documentRequests.map(item => ({ ...item }))
    sendSnapshot.current ??= { ids: readyItems.map(item => item.rosterId), items: readyItems.map(item => ({ ...item })), applySignature }
    sending.current = true
    setLocked(true)
    setBusy(true); setError('')
    try {
      const snapshot = sendSnapshot.current
      const result = await sendOfferMail(clientId, snapshot.ids, requestId.current, snapshot.items, retryFailed, documentSnapshot.current, compose, { releaseBeforeSend: true, applySignature: snapshot.applySignature, sendUpdated })
      if (!alive.current) return
      if (!result.ok || !result.data) { setError(result.error || 'Unable to queue offer emails. Retry this same action to check its result.'); return }
      onQueued(result.data)
      if ((result.data.totalEmails ?? 0) > 0) window.dispatchEvent(new Event('recruitment:roster-changed'))
      window.dispatchEvent(new Event('hrms:actions-changed'))
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Unable to queue offer emails. Retry this same action to check its result.') }
    finally { sending.current = false; if (alive.current) setBusy(false) }
  }
  return <><Drawer open title={loading ? 'Checking selected offer emails…' : `Email offer letters (${readyCount} to send)`} className="document-roster-mail-drawer" width="min(1150px, 98vw)" onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} footer={<>{error && <Alert className="offer-mail-footer-feedback" type="error" showIcon message={error} />}<Space wrap>{!!error && !locked && <Button disabled={busy || loading} onClick={() => setCheckVersion(value => value + 1)}>Retry checks</Button>}<Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="primary" loading={busy} disabled={loading || !readyCount || !!error && !locked || items.length !== ids.length || !composer.ready || composer.uploading || !!composer.validationError || !documents.ready && !documentSnapshot.current} onClick={() => void send()}>{locked && error ? 'Retry same send' : 'Send email'} ({readyCount})</Button></Space></>}>
    <Alert type="info" showIcon message="Offer PDF and document upload link" description="Preview each letter under Attachments. Candidates can use the upload link without a login." />
    <Space wrap><Tag>{ids.length} selected</Tag><Tag color="blue">Will email: {readyCount}</Tag><Tag color="orange">Need details: {items.filter(item => !['Ready', 'Skipped'].includes(item.status)).length}</Tag><Tag>Already sent / queued: {items.filter(item => item.status === 'Skipped').length}</Tag></Space>
    {signatureLoaded && hasSignature && <Space><Switch aria-label="Apply saved signature and stamp" checked={applySignature} disabled={busy || locked} onChange={setApplySignature} /><span>Apply saved signature and stamp</span></Space>}
    {!loading && !error && !readyCount && <Alert type="info" showIcon message="No new emails to send. Review the row statuses below." />}
    {!!readyCount && <><RecruitmentMailComposerFields composer={composer} recipients={readyItems.map(item => ({ id: String(item.rosterId), name: item.candidateName, email: item.email }))}
      lockedFiles={readyItems.map(item => ({ id: String(item.rosterId), name: `${item.candidateName} · offer letter.pdf`, sizeBytes: 0, locked: true }))}
      onPreviewLocked={file => setPreviewItem(readyItems.find(item => String(item.rosterId) === file.id) || null)} />
    <OfferDocumentRequestFields fields={documents.fields} value={documents.documentRequests} onChange={documents.setDocumentRequests} loading={documents.loading} error={documents.error} disabled={busy || locked} onRetry={documents.refresh} /></>}
    <div className="offer-mail-recipient-region"><OfferMailTable rows={items} loading={loading} onConversation={setConversationId} /></div>
  </Drawer>
    <Drawer title="Offer preview" open={!!previewItem} width="min(1050px, 98vw)" onClose={() => setPreviewItem(null)}>
      {previewItem && <OfferLetterPreview inline title={previewItem.candidateName} rosterPreviewPath={previewItem.releaseId && !previewItem.needsRelease
        ? `/api/recruitment/document-roster/rows/${previewItem.rosterId}/released-pdf?clientId=${clientId}&releaseId=${previewItem.releaseId}`
        : rosterOfferPreviewPath(clientId, previewItem.rosterId, true, applySignature, previewItem.revision)} />}
    </Drawer>
    {conversationId && <RecruitmentMailConversation key={`${clientId}:${conversationId}`} clientId={clientId} sourceId={conversationId} onClose={() => setConversationId(null)} />}</>
}

function OfferMailTable({ rows, loading = false, onConversation }: { rows: OfferMailItem[]; loading?: boolean; onConversation?: (id: number) => void }) {
  return <DataTable fillHeight rows={rows} loading={loading} getRowId={row => row.rosterId} title="Offer email recipients" exportFileName="offer-email-recipients" actions={onConversation ? row => <Button size="small" onClick={() => onConversation(row.rosterId)}>Conversation</Button> : undefined} columns={[
    { key: 'candidateCode', label: 'Profile code', width: 150 }, { key: 'candidateName', label: 'Candidate', width: 210 }, { key: 'email', label: 'Email', width: 230 },
    { key: 'status', label: 'Status', width: 140 }, { key: 'sentCopyStatus', label: 'Sent-folder copy', width: 145 }, { key: 'message', label: 'Details', width: 360 },
  ]} />
}
