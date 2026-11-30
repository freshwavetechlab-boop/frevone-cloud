import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Tag } from 'antd'
import { CheckCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import AgenticAssistant from './agentic/AgenticAssistant'
import type { AgenticAnswers } from './agentic/agenticFlow'
import { applyOfferSetup, ensureOfferSetupPipeline, getAgenticOfferSuggestions, getOfferSetupOptions, previewOfferSetup,
  type AgenticOfferSuggestions, type OfferSetupOptions, type OfferSetupPlan, type OfferSetupResult, type OfferSetupRow } from '../services/recruitmentOfferSetupService'
import { freezeOfferSetupDefaults, offerSetupGroups, offerSetupPipeline, offerSetupQuestions, offerSetupValue, type OfferSetupGroupDefaults } from '../utils/recruitmentOfferSetup'

export default function RecruitmentOfferSetupAssistant({ clientId, rows = [], rosterIds = [], onImport, onCancel, onDone, onBusyChange }: {
  clientId: number; rows?: OfferSetupRow[]; rosterIds?: number[]; onImport?: () => Promise<number[]>
  onCancel: () => void; onDone: (result: OfferSetupResult | null) => void | Promise<void>; onBusyChange?: (busy: boolean) => void
}) {
  const [options, setOptions] = useState<OfferSetupOptions | null>(null), [suggestions, setSuggestions] = useState<AgenticOfferSuggestions | null>(null)
  const [accepted, setAccepted] = useState<AgenticAnswers>({})
  const [groupDefaults, setGroupDefaults] = useState<OfferSetupGroupDefaults>({})
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(''), [phase, setPhase] = useState(''), [revision, setRevision] = useState(0)
  const [refreshSaved, setRefreshSaved] = useState(false)
  const [result, setResult] = useState<OfferSetupResult | null>(null), [completed, setCompleted] = useState(false)
  const generation = useRef(0), pending = useRef(false), imported = useRef<Promise<number[]> | null>(null), savedIds = useRef<number[]>(rosterIds)
  const pipelineReceipt = useRef<{ choice: string; versionId?: number | null; name: string; warnings: string[] } | null>(null)
  const scope = useRef(clientId); scope.current = clientId
  const sourceKey = JSON.stringify({ clientId, rows, rosterIds })
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => { savedIds.current = rosterIds; imported.current = null; pipelineReceipt.current = null; setCompleted(false); setResult(null); setAccepted({}); setGroupDefaults({}); setRefreshSaved(false) }, [sourceKey])
  useEffect(() => {
    const token = ++generation.current
    setLoading(true); setError(''); setOptions(null); setSuggestions(null)
    const useSaved = refreshSaved && savedIds.current.length > 0
    void getOfferSetupOptions(clientId, useSaved ? [] : rows, useSaved ? savedIds.current : rosterIds).then(response => {
      if (generation.current !== token) return
      if (!response.ok || !response.data || !Array.isArray(response.data.groups) || !Array.isArray(response.data.pipelines)) {
        setError(response.error || 'Unable to prepare hiring suggestions. Your upload is retained.'); return
      }
      const prepared = response.data
      setOptions(prepared)
      void getAgenticOfferSuggestions(clientId, prepared).then(ai => {
        if (generation.current === token && ai.ok && ai.data) setSuggestions(ai.data)
      }).catch(() => { /* The existing facts remain usable when the suggestion service is unavailable. */ })
    }).catch(() => { if (generation.current === token) setError('Unable to prepare hiring suggestions. Retry without uploading the file again.') })
      .finally(() => { if (generation.current === token) setLoading(false) })
    return () => { generation.current++ }
  }, [sourceKey, revision, refreshSaved]) // The content key invalidates suggestions when the reviewed selection changes.

  const persistProfiles = async () => {
    if (onImport && !savedIds.current.length) {
      setPhase('Saving the reviewed profiles…')
      // Keep the receipt on failure too: an uncertain request must not import twice.
      imported.current ??= onImport()
      let ids: number[]
      try { ids = await imported.current }
      catch (exception) { throw new Error(`${exception instanceof Error ? exception.message : 'The import result could not be confirmed.'} Return to the saved list or preview again before importing another time.`) }
      if (!ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('The import returned no confirmed saved profile IDs. Return to the import results to review skipped rows or check the saved list before retrying hiring setup.')
      savedIds.current = ids
    }
    if (!savedIds.current.length) throw new Error('Select at least one saved or reviewed profile.')
  }
  const saveWithoutSetup = async () => {
    if (pending.current) return
    pending.current = true; setBusy(true); setError('')
    const token = generation.current
    try { await persistProfiles(); if (generation.current === token) await onDone(null) }
    catch (exception) { if (generation.current === token) setError(exception instanceof Error ? exception.message : 'The import result could not be confirmed. Return to the saved list before trying again.') }
    finally { pending.current = false; if (generation.current === token) { setBusy(false); setPhase('') } }
  }

  const save = async (answers: AgenticAnswers) => {
    if (!options || pending.current) return
    pending.current = true; setBusy(true); setError('')
    const token = generation.current, requestedClient = clientId
    try {
      await persistProfiles()
      if (generation.current !== token || scope.current !== requestedClient) return
      const pipelineChoice = offerSetupPipeline(clientId, options, answers)
      if (!options.canCreateHiring || pipelineChoice.mode === 'Skip') {
        setCompleted(true); setResult(null); return
      }
      let versionId = pipelineChoice.pipelineVersionId
      if (pipelineChoice.mode !== 'Existing') {
        const choiceKey = JSON.stringify(pipelineChoice)
        if (pipelineReceipt.current?.choice !== choiceKey) {
          setPhase('Preparing this client’s hiring journey…')
          const ensured = await ensureOfferSetupPipeline(clientId, pipelineChoice)
          if (!ensured.ok || !ensured.data) throw new Error(ensured.error || 'The profiles are saved. The hiring journey could not be prepared; retry this setup.')
          pipelineReceipt.current = { choice: choiceKey, versionId: ensured.data.versionId, name: ensured.data.name, warnings: ensured.data.warnings || [] }
        }
        versionId = pipelineReceipt.current?.versionId || undefined
      }
      const order = String(offerSetupValue(answers, 'work-order', 'answer', 'New'))
      const plan: OfferSetupPlan = {
        clientId, rosterIds: savedIds.current, pipelineVersionId: versionId,
        ...(order.startsWith('existing:') ? { workOrderId: Number(order.slice(9)) }
          : { workOrderName: order.startsWith('new:') ? order.slice(4) : order === 'New' ? `${options.clientName} · Imported hiring` : order }),
        groups: offerSetupGroups(options, answers, suggestions, groupDefaults),
      }
      setPhase('Checking the grouped jobs and candidate links…')
      const reviewed = await previewOfferSetup(plan)
      if (!reviewed.ok || !reviewed.data?.previewToken || reviewed.data.canApply === false)
        throw new Error(reviewed.error || reviewed.data?.message || 'The profiles are saved. Review the hiring details and retry the setup.')
      if (generation.current !== token || scope.current !== requestedClient) return
      setPhase('Saving the confirmed hiring setup…')
      const applied = await applyOfferSetup(plan, reviewed.data.previewToken)
      if (!applied.ok || !applied.data) throw new Error(applied.error || 'The profiles are saved. Hiring setup could not be confirmed; retry to check the existing records.')
      if (generation.current !== token || scope.current !== requestedClient) return
      setResult({ ...applied.data, warnings: [...new Set([...(pipelineReceipt.current?.warnings || []), ...(applied.data.warnings || [])])] }); setCompleted(true)
      window.dispatchEvent(new Event('recruitment:roster-changed'))
    } catch (exception) {
      if (generation.current === token && scope.current === requestedClient) setError(exception instanceof Error ? exception.message : 'Unable to complete the setup. The reviewed upload is retained.')
    } finally { pending.current = false; if (generation.current === token) { setBusy(false); setPhase('') } }
  }
  const reviewGroups = result?.groups?.filter(group => group.status === 'Review') || []
  if (completed) return <div className="agentic-assistant"><div className="agentic-assistant-content"><Alert showIcon type={reviewGroups.length ? 'warning' : 'success'} icon={reviewGroups.length ? undefined : <CheckCircleOutlined />}
    message={result ? `${result.createdGroups || 0} groups created · ${result.reusedGroups || 0} reused · ${reviewGroups.length} need review` : 'Profiles saved'}
    description={result ? `${result.linkedRows || 0} profile links saved · ${result.createdApplications || 0} applications created · ${result.completedJourneys || 0} journeys completed. ${reviewGroups.length ? 'Review the remaining groups below.' : ''}` : 'You can complete hiring setup later from the saved list.'} />
    {result?.warnings?.map((warning, index) => <Alert key={index} type="warning" showIcon message={warning} />)}
    {reviewGroups.map(group => <Alert key={`review:${group.key}`} type="warning" showIcon message={group.suggestedJdName || group.roleTitle || 'Hiring group needs review'} description={group.message} />)}
    {result?.groups?.filter(group => group.publicationStatus && !['Published', 'Not requested'].includes(group.publicationStatus)).map((group, index) => <Alert key={group.key || index} type="info" showIcon message={`${group.suggestedJdName || group.roleTitle || 'Job'} · ${group.publicationStatus}`} description={group.publicationMessage || group.message} />)}
    </div><footer className="agentic-assistant-actions"><Button type="primary" onClick={() => void onDone(result)}>Done</Button></footer></div>
  if (loading || !options) return <div className="agentic-assistant"><div className="agentic-assistant-content">{error ? <Alert type="error" showIcon message={error} /> : <Alert type="info" showIcon message="Preparing suggestions from the reviewed import…" />}{phase && <Alert type="info" showIcon message={phase} />}</div>
    <footer className="agentic-assistant-actions"><Button disabled={busy} onClick={onCancel}>Back to import</Button>{error && <><Button disabled={busy} icon={<ReloadOutlined />} onClick={() => setRevision(value => value + 1)}>Retry</Button>{onImport && <Button type="primary" loading={busy} onClick={() => void saveWithoutSetup()}>Save profiles without hiring setup</Button>}</>}</footer></div>
  const questions = offerSetupQuestions(clientId, options, suggestions, accepted, groupDefaults)
  return <div className="agentic-offer-workspace">
    {suggestions?.source === 'ai' && <Tag color="purple">AI suggestions{suggestions.model ? ` · ${suggestions.model}` : ''}</Tag>}
    {options.warnings?.map((warning, index) => <Alert key={index} type="info" showIcon message={warning} />)}
    {phase && <Alert type="info" showIcon message={phase} />}
    {error && savedIds.current.length > 0 && <Button icon={<ReloadOutlined />} disabled={busy} onClick={() => {
      setAccepted(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key.startsWith('pipeline-'))))
      setGroupDefaults({}); setRefreshSaved(true); setRevision(value => value + 1)
    }}>Refresh hiring choices</Button>}
    <AgenticAssistant key={revision} title="Hiring setup assistant" initialAnswers={accepted} questions={questions} busy={busy} error={error} onCancel={onCancel} onComplete={save} onAnswersChange={setAccepted}
      onQuestionAccepted={(question, answers) => { if (question.id === 'group-review' && offerSetupValue(answers, 'group-review') === 'Suggested') setGroupDefaults(previous => freezeOfferSetupDefaults(options, answers, suggestions, previous)) }}
      finalLabel={savedIds.current.length ? 'Save hiring setup' : 'Save profiles and setup'} review={answers => {
        const pipeline = offerSetupPipeline(clientId, options, answers), groups = offerSetupGroups(options, answers, suggestions, groupDefaults)
        const setup = options.canCreateHiring && pipeline.mode !== 'Skip'
        const order = String(offerSetupValue(answers, 'work-order', 'answer', 'New'))
        const orderName = order.startsWith('existing:') ? options.workOrders.find(item => item.id === Number(order.slice(9)))?.label || 'Selected work order'
          : order.startsWith('new:') ? order.slice(4) : order === 'New' ? `${options.clientName} · Imported hiring` : order
        return <div className="agentic-offer-review"><p><strong>{rows.length || rosterIds.length} reviewed profiles</strong>{setup ? ` · ${groups.length} job groups` : ' · hiring setup deferred'}</p>
          {setup && <><p>Hiring journey: {pipeline.name || options.pipelines.find(item => item.versionId === pipeline.pipelineVersionId)?.name || 'Existing journey'}</p>
            <p>Work order / import record: {orderName}</p>
            {groups.map((group, index) => <div key={group.key}><strong>{group.title || options.groups[index].existingJds.find(jd => jd.id === group.existingJdId)?.title || options.groups[index].roleTitle}</strong>
              <p>{options.groups[index].workLocation || 'Location not specified'} · {group.openings} openings · {group.mode === 'Historical' ? 'Historical record' : 'Active hiring'}{group.publish ? ' · Publish if ready' : ''}</p>
              {group.description && <details><summary>JD details</summary><p>{group.description}</p></details>}</div>)}
            {groups.some(group => group.publish) && <Alert type="info" showIcon message="Publishing follows the existing JD readiness checks. Jobs needing details remain available for review." />}</>}
        </div>
      }} />
  </div>
}
