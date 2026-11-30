import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Alert, Button, Drawer, Select, Space, Tag } from 'antd'
import DataTable from './DataTable'
import BulkMailProgress from './BulkMailProgress'
import { openReleasedOfferPdf, previewOfferMail, sendOfferMail, type OfferDocumentRequestSelection, type OfferMailItem, type OfferMailJob } from '../services/recruitmentOfferMailService'
import { useOfferDocumentRequests } from '../hooks/useOfferDocumentRequests'
import OfferDocumentRequestFields from './OfferDocumentRequestFields'
import { useRecruitmentMailComposer } from '../hooks/useRecruitmentMailComposer'
import RecruitmentMailComposerFields from './RecruitmentMailComposerFields'
import RecruitmentMailConversation from './RecruitmentMailConversation'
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

export default function RecruitmentOfferMail({ clientId, ids, retryFailed, onClose, onQueued }: { clientId: number; ids: number[]; retryFailed: boolean; onClose: () => void; onQueued: (job: OfferMailJob) => void }) {
  const [items, setItems] = useState<OfferMailItem[]>([]), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const documents = useOfferDocumentRequests(clientId)
  const composer = useRecruitmentMailComposer(clientId, `roster:${ids.join(',')}:${retryFailed}`)
  const [conversationId, setConversationId] = useState<number | null>(null)
  const [locked, setLocked] = useState(false)
  const documentSnapshot = useRef<OfferDocumentRequestSelection[] | null>(null)
  // Reuse this id after an uncertain response: retrying cannot create two sends.
  const requestId = useRef(crypto.randomUUID())
  const sending = useRef(false)
  useEffect(() => {
    let active = true
    void previewOfferMail(clientId, ids, retryFailed).then(result => { if (!active) return; if (result.ok) setItems(result.data.items); else setError(result.error || 'Unable to preview offer email recipients.') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [clientId, ids, retryFailed])
  const send = async () => {
    if (sending.current || busy || loading || items.length !== ids.length) return
    if (items.some(item => item.status === 'Ready') && !documents.ready && !documentSnapshot.current) { setError(documents.error || 'Select at least one document before emailing the offer letters.'); return }
    const compose = composer.capture()
    if (!compose) { setError(composer.error || composer.validationError || 'Wait for the email composer and attachments to finish loading.'); return }
    documentSnapshot.current ??= documents.documentRequests.map(item => ({ ...item }))
    sending.current = true
    setLocked(true)
    setBusy(true); setError('')
    try {
      const result = await sendOfferMail(clientId, ids, requestId.current, items, retryFailed, documentSnapshot.current, compose)
      if (!result.ok || !result.data) { setError(result.error || 'Unable to queue offer emails. Retry this same action to check its result.'); return }
      onQueued(result.data)
      window.dispatchEvent(new Event('hrms:actions-changed'))
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to queue offer emails. Retry this same action to check its result.') }
    finally { sending.current = false; setBusy(false) }
  }
  return <><Drawer open title={`Email selected offer letters (${ids.length})`} className="document-roster-mail-drawer" width="min(1150px, 98vw)" onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} footer={<>{error && <Alert className="offer-mail-footer-feedback" type="error" showIcon message={error} />}<Space wrap><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="primary" loading={busy} disabled={loading || !!error && !items.length || items.length !== ids.length || !composer.ready || composer.uploading || !!composer.validationError || items.some(item => item.status === 'Ready') && !documents.ready && !documentSnapshot.current} onClick={() => void send()}>Queue emails ({items.filter(item => item.status === 'Ready').length})</Button></Space></>}>
    <Alert type="info" showIcon message="Email the released PDF and document-upload link" description="Choose the documents to request below. Candidates can upload without a login and submit once. The released PDF is attached; drafts and outdated letters are not emailed." />
    <Space wrap><Tag color="blue">Ready: {items.filter(item => item.status === 'Ready').length}</Tag><Tag color="orange">Need attention: {items.filter(item => !['Ready', 'Skipped'].includes(item.status)).length}</Tag><Tag>Previously handled: {items.filter(item => item.status === 'Skipped').length}</Tag></Space>
    <RecruitmentMailComposerFields composer={composer} recipients={items.map(item => ({ id: String(item.rosterId), name: item.candidateName, email: item.email }))}
      lockedFiles={items.filter(item => !!item.releaseId).map(item => ({ id: String(item.rosterId), name: `${item.candidateName} · offer letter.pdf`, sizeBytes: 0, locked: true }))}
      onPreviewLocked={file => { const item = items.find(item => String(item.rosterId) === file.id); if (item?.releaseId) return openReleasedOfferPdf(clientId, item.rosterId, item.releaseId) }} />
    <OfferDocumentRequestFields fields={documents.fields} value={documents.documentRequests} onChange={documents.setDocumentRequests} loading={documents.loading} error={documents.error} disabled={busy || locked} onRetry={documents.refresh} />
    <div className="offer-mail-recipient-region"><OfferMailTable rows={items} loading={loading} onConversation={setConversationId} /></div>
  </Drawer>{conversationId && <RecruitmentMailConversation key={`${clientId}:${conversationId}`} clientId={clientId} sourceId={conversationId} onClose={() => setConversationId(null)} />}</>
}

function OfferMailTable({ rows, loading = false, onConversation }: { rows: OfferMailItem[]; loading?: boolean; onConversation?: (id: number) => void }) {
  return <DataTable fillHeight rows={rows} loading={loading} getRowId={row => row.rosterId} title="Offer email recipients" exportFileName="offer-email-recipients" actions={onConversation ? row => <Button size="small" onClick={() => onConversation(row.rosterId)}>Conversation</Button> : undefined} columns={[
    { key: 'candidateCode', label: 'Profile code', width: 150 }, { key: 'candidateName', label: 'Candidate', width: 210 }, { key: 'email', label: 'Email', width: 230 },
    { key: 'status', label: 'Status', width: 140 }, { key: 'sentCopyStatus', label: 'Sent-folder copy', width: 145 }, { key: 'message', label: 'Details', width: 360 },
  ]} />
}
