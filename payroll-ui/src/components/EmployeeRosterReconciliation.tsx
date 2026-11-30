import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Drawer, Input, Space, Tag } from 'antd'
import { DownloadOutlined, EditOutlined, ReloadOutlined, SafetyCertificateOutlined, UserSwitchOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import EmployeeResignationAction from './EmployeeResignationAction'
import { previewEmployeeRoster, type EmployeeRosterClassification, type EmployeeRosterPreview } from '../services/employeeRosterReconciliationService'
import type { EmployeeImportPreflight } from '../services/settingsService'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { applyRosterEmployeeCodes } from '../utils/employeeRosterReconciliation'
import './EmployeeRosterReconciliation.css'

type Category = EmployeeRosterClassification | 'Missing' | 'All'
type Row = { key: string; category: Exclude<Category, 'All'>; employeeId: number; employeeCode: string; employeeName: string; source: string; reasons: string[] }
type Props = {
  clientId: number; clientName: string; file: File; codePrefix?: string; open: boolean; onClose: () => void
  onReviewImport: (file: File, review: EmployeeImportPreflight) => void
  onEditUpload: (file: File) => void
  onRehire: (employeeId: number) => void; onExportAll: () => void | Promise<void>; onChanged: () => void | Promise<void>
}
const today = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
const categories: { key: Exclude<Category, 'All'>; label: string; count: keyof EmployeeRosterPreview['counts']; color: string }[] = [
  { key: 'Existing', label: 'Existing · update', count: 'existing', color: 'blue' }, { key: 'New', label: 'New · add', count: 'new', color: 'green' },
  { key: 'Missing', label: 'Missing from file', count: 'missing', color: 'gold' }, { key: 'Conflict', label: 'Conflicts', count: 'conflicts', color: 'red' },
  { key: 'Returning', label: 'Returning · Rehire', count: 'returning', color: 'purple' },
]

export default function EmployeeRosterReconciliation(p: Props) {
  const [asOfDate, setAsOfDate] = useState(today), [completeRoster, setCompleteRoster] = useState(false), [prefix, setPrefix] = useState(p.codePrefix || '')
  const [preview, setPreview] = useState<EmployeeRosterPreview | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [category, setCategory] = useState<Category>('All'), [selected, setSelected] = useState<number[]>([]), [resignOpen, setResignOpen] = useState(false), [exporting, setExporting] = useState(false)
  const [snapshot, setSnapshot] = useState(''), [codeNotice, setCodeNotice] = useState('')
  const generation = useRef(0), controller = useRef<AbortController | null>(null), busyRef = useRef(false), source = useRef(p.file), table = useRef<HTMLDivElement | null>(null)
  const propsRef = useRef(p); propsRef.current = p
  const config = useRef({ asOfDate, completeRoster, prefix }); config.current = { asOfDate, completeRoster, prefix }
  const resignRef = useRef(resignOpen); resignRef.current = resignOpen
  const currentSnapshot = `${p.clientId}|${asOfDate}|${completeRoster}|${prefix.trim()}`
  const stale = snapshot !== currentSnapshot

  const compare = async (settings = config.current): Promise<{ data: EmployeeRosterPreview; file: File } | null> => {
    if (!p.open || !p.clientId || !/^\d{4}-\d{2}-\d{2}$/.test(settings.asOfDate) || busyRef.current) return null
    const version = ++generation.current, clientId = p.clientId
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort
    busyRef.current = true; setBusy(true); setError(''); setPreview(null)
    const inScope = () => version === generation.current && !abort.signal.aborted && propsRef.current.clientId === clientId && propsRef.current.open
    try {
      let file = source.current
      const request = () => previewEmployeeRoster({ clientId, file, asOfDate: settings.asOfDate, completeRoster: settings.completeRoster, codePrefix: settings.prefix }, { signal: abort.signal })
      let response = await request()
      if (!inScope()) return null
      if (!response.ok) throw Error(response.error)
      if (response.data.codeResolutions?.length) {
        const resolutions = response.data.codeResolutions
        file = await applyRosterEmployeeCodes(file, resolutions)
        if (!inScope()) return null
        response = await request()
        if (!inScope()) return null
        if (!response.ok) throw Error(response.error)
        if (response.data.codeResolutions?.length) throw Error('Employee code review changed again. Reopen the upload preview before continuing.')
        source.current = file
        setCodeNotice(`${resolutions.filter(row => row.kind === 'Recovered').length} existing codes recovered · ${resolutions.filter(row => row.kind === 'Generated').length} new codes generated. No employees have been saved.`)
      }
      const data = response.data
      if (data.clientId !== clientId || data.asOfDate !== settings.asOfDate || data.completeRoster !== settings.completeRoster)
        throw Error('The comparison belongs to a different client or date. Compare the list again.')
      setPreview(data); setSnapshot(`${clientId}|${settings.asOfDate}|${settings.completeRoster}|${settings.prefix.trim()}`)
      setSelected(current => current.filter(id => data.missingEmployees.some(row => row.id === id)))
      return { data, file }
    } catch (e) { if (inScope()) setError(e instanceof Error ? e.message : 'The client list could not be compared.'); return null }
    finally { if (version === generation.current) { busyRef.current = false; setBusy(false) } }
  }
  const refresh = useRef(compare); refresh.current = compare
  useEffect(() => {
    source.current = p.file; setPreview(null); setSelected([]); setSnapshot(''); setCodeNotice(''); setCategory('All'); setResignOpen(false)
    const settings = { ...config.current, completeRoster: false, prefix: p.codePrefix || '' }
    setCompleteRoster(false); setPrefix(settings.prefix)
    if (p.open) void refresh.current(settings)
    return () => { generation.current++; controller.current?.abort(); busyRef.current = false }
  }, [p.clientId, p.file])
  // Identity review temporarily hides this drawer. Keep the compared file,
  // full-list declaration and selection when Cancel returns to this step.
  useEffect(() => {
    if (!p.open) {
      generation.current++; controller.current?.abort(); busyRef.current = false; setBusy(false)
    } else if (!preview && !busyRef.current) void refresh.current()
  }, [p.open, p.clientId, p.file])
  useEffect(() => onEmployeeMasterSaved(p.clientId, () => {
    if (resignRef.current || !propsRef.current.open) setSnapshot('')
    else void refresh.current()
  }), [p.clientId])

  const rows: Row[] = preview ? [...preview.rows.map(row => ({ key: `file:${row.sheet}:${row.rowNumber}`, category: row.classification, employeeId: row.employeeId || 0,
    employeeCode: row.employeeCode || 'Code pending', employeeName: row.employeeName, source: `${row.sheet} · row ${row.rowNumber}`, reasons: row.reasons || [] })),
    ...preview.missingEmployees.map(row => ({ key: `missing:${row.id}`, category: 'Missing' as const, employeeId: row.id, employeeCode: row.employeeCode, employeeName: row.name,
      source: 'Employee Master · full client list', reasons: ['Not found in this uploaded list. Review before choosing resignation.'] }))] : []
  const shown = rows.filter(row => category === 'All' || row.category === category)
  const missing = preview?.missingEmployees.filter(row => selected.includes(row.id)) || []
  const importReady = !busy && !stale && !!preview?.importReview.reviewToken && (preview.counts.existing + preview.counts.new + preview.counts.conflicts > 0)
  const resignReady = !busy && !stale && completeRoster && preview?.canResign === true && !!preview.previewToken && !!missing.length && missing.length <= 1000 && !preview.counts.conflicts && !preview.errors?.length
  const chooseCategory = (value: Category) => { setCategory(value); window.requestAnimationFrame(() => { table.current?.scrollIntoView({ block: 'nearest' }); table.current?.focus({ preventScroll: true }) }) }
  const openResignation = async () => {
    if (!resignReady || busyRef.current) return
    const chosen = [...selected], result = await compare()
    if (!result || !result.data.completeRoster || !result.data.canResign || !result.data.previewToken || result.data.counts.conflicts || result.data.errors?.length) return
    if (!chosen.length || chosen.some(id => !result.data.missingEmployees.some(row => row.id === id))) { setError('The client list changed. Review the currently missing employees and select them again.'); return }
    setSelected(chosen); setResignOpen(true)
  }
  return <>
    <Drawer open={p.open} title={<span><SafetyCertificateOutlined /> Employee Sanitization</span>} width="min(1180px,100vw)" rootClassName="employee-roster-reconciliation" onClose={() => { if (!resignOpen) p.onClose() }} closable={!resignOpen} maskClosable={!resignOpen}
      footer={<div className="employee-roster-footer"><span>{preview ? `${preview.counts.existing} existing · ${preview.counts.new} new · ${preview.counts.missing} missing` : 'Compare the full client list before applying changes.'}</span><Space wrap>
        <Button onClick={p.onClose} disabled={resignOpen}>Close</Button><Button data-testid="roster-review-import" type="primary" disabled={!importReady || resignOpen} onClick={() => { if (importReady && preview) p.onReviewImport(source.current, preview.importReview) }}>Review add / update</Button>
        <Button danger data-testid="roster-resign-missing" disabled={!resignReady || resignOpen} onClick={() => void openResignation()}>Review resignation ({missing.length})</Button>
      </Space></div>}>
      <div className="employee-roster-context"><div><strong>{p.clientName}</strong><small>{p.file.name}</small></div><Space wrap><Button icon={<EditOutlined />} disabled={busy || resignOpen} onClick={() => p.onEditUpload(source.current)}>Edit uploaded rows</Button><Button icon={<DownloadOutlined />} loading={exporting} disabled={busy || resignOpen} onClick={async () => { setExporting(true); try { await p.onExportAll() } catch (e) { setError(e instanceof Error ? e.message : 'The client list could not be exported.') } finally { setExporting(false) } }}>Export full client list</Button></Space></div>
      <div className="employee-roster-controls"><label><span>List as of</span><Input aria-label="Client list as of date" type="date" value={asOfDate} disabled={busy || resignOpen} onChange={event => setAsOfDate(event.target.value)} /></label>
        <label><span>New employee code prefix</span><Input aria-label="Reconciliation employee code prefix" value={prefix} maxLength={30} disabled={busy || resignOpen} placeholder="Use client code" onChange={event => setPrefix(event.target.value.toUpperCase())} /></label>
        <Button data-testid="roster-compare" icon={<ReloadOutlined />} loading={busy} disabled={busy || resignOpen || !asOfDate} onClick={() => void compare()}>Compare list</Button>
      </div>
      <Checkbox data-testid="roster-full-list" checked={completeRoster} disabled={busy || resignOpen} onChange={event => { const value = event.target.checked; setCompleteRoster(value); void compare({ ...config.current, completeRoster: value }) }}>This file contains this client’s complete employee list for the selected date.</Checkbox>
      <p className="employee-roster-help">A partial file can add or update employees. Missing employees can be reviewed for resignation only after confirming a complete list. Nothing is saved by this comparison.</p>
      {error && <Alert type="error" showIcon message={error} />}
      {preview?.errors?.length ? <Alert type="error" showIcon message={preview.errors.join(' ')} /> : null}
      {codeNotice && <Alert type="info" showIcon message={codeNotice} />}
      {missing.length > 1000 && <Alert type="warning" showIcon message="Select up to 1,000 missing employees for one resignation review. Finish that selection, refresh the comparison, then review the remaining employees." />}
      {stale && preview && <Alert type="warning" showIcon message="The date or code prefix changed. Compare the list again before applying changes." />}
      <div className="employee-roster-cards" aria-label="Client list comparison categories">{categories.map(item => <button key={item.key} type="button" aria-pressed={category === item.key} disabled={!preview || busy} data-testid={`roster-category-${item.key.toLowerCase()}`} onClick={() => chooseCategory(item.key)}><b>{preview?.counts[item.count] ?? '—'}</b><Tag color={item.color}>{item.label}</Tag></button>)}</div>
      <div className="employee-roster-table-heading"><strong>{category === 'All' ? 'All comparison rows' : categories.find(item => item.key === category)?.label}</strong><Space wrap>
        <Button size="small" disabled={category === 'All'} onClick={() => chooseCategory('All')}>Show all</Button>
        {category === 'Missing' && <><Button size="small" disabled={busy || !preview?.missingEmployees.length} onClick={() => setSelected(preview?.missingEmployees.map(row => row.id) || [])}>Select all missing</Button><Button size="small" disabled={!selected.length || busy} onClick={() => setSelected([])}>Clear selection</Button></>}
      </Space></div>
      <div ref={table} tabIndex={-1} className="employee-roster-results">
        <DataTable key={`${preview?.previewToken || 'pending'}:${category}`} rows={shown} loading={busy} getRowId={row => row.key} hideExport title="Client list comparison" emptyText={busy ? 'Comparing the full client list…' : preview ? 'No employees in this category.' : 'Compare the uploaded list to view results.'}
          rowSelection={{ selectedRowKeys: missing.map(row => `missing:${row.id}`), onChange: keys => setSelected(keys.map(key => Number(String(key).replace(/^missing:/, ''))).filter(id => preview?.missingEmployees.some(row => row.id === id))), getCheckboxProps: row => ({ disabled: busy || resignOpen || row.category !== 'Missing' }), preserveSelectedRowKeys: true }}
          columns={[{ key: 'employeeName', label: 'Employee', width: 220, wrap: true, render: row => <><strong>{row.employeeName}</strong><small>{row.employeeCode}</small></> },
            { key: 'category', label: 'Result', width: 160, render: row => <Tag color={categories.find(item => item.key === row.category)?.color}>{categories.find(item => item.key === row.category)?.label}</Tag> },
            { key: 'source', label: 'Source', width: 210, wrap: true }, { key: 'reasons', label: 'Review / next step', width: 340, wrap: true, value: row => row.reasons.join(' · ') }]}
          actions={shown.some(row => row.category === 'Returning' || row.category === 'Conflict') ? row => row.category === 'Returning' && row.employeeId > 0 ? <Button size="small" icon={<UserSwitchOutlined />} disabled={busy || resignOpen} onClick={() => p.onRehire(row.employeeId)}>Review Rehire</Button> : row.category === 'Conflict' ? <Button size="small" disabled={!importReady || resignOpen} onClick={() => { if (preview) p.onReviewImport(source.current, preview.importReview) }}>Review identity</Button> : null : undefined} />
      </div>
    </Drawer>
    {resignOpen && preview && <EmployeeResignationAction clientId={p.clientId} employees={missing} open hideTrigger rosterPreviewToken={preview.previewToken} onOpenChange={setResignOpen} onSaved={async () => { setResignOpen(false); setSelected([]); await p.onChanged(); await compare() }} />}
  </>
}
