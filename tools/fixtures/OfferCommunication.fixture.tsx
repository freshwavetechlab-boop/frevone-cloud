import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Alert, Button, ConfigProvider, Space, Tag } from 'antd'
import 'antd/dist/reset.css'
import '/src/index.css'
import '/src/OrganizationSetup.css'
import '/src/ModuleDrawer.css'
import '/src/AppShell.css'
import theme from '/src/theme/hrmsTheme'
import ToastProvider from '/src/components/ToastProvider'
import RecruitmentOfferMail from '/src/components/RecruitmentOfferMail'
import RecruitmentMailConversation from '/src/components/RecruitmentMailConversation'

const ids = [101, 102]
function LocalOfferCommunication() {
  const [sendOpen, setSendOpen] = useState(true), [sendVersion, setSendVersion] = useState(0)
  const [conversationId, setConversationId] = useState<number | null>(null), [state, setState] = useState<any>(null)
  const [lastJob, setLastJob] = useState<any>(null)
  const refresh = async () => setState(await fetch('/__fixture/state').then(response => response.json()))
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 1200)
    return () => window.clearInterval(timer)
  }, [])
  return <main style={{ minHeight: '100dvh', padding: 20, maxWidth: 1400, margin: 'auto' }}>
    <Alert type="warning" showIcon message="LOCAL UI QA · Synthetic data only" description="Real offer composer and email conversation components; all API responses, queues and uploads live in this loopback fixture's memory. No real emails or production data." />
    <h1 style={{ fontSize: 24, margin: '18px 0 8px' }}>Offer letters · Shared Communication</h1>
    <Space wrap style={{ marginBottom: 18 }}>
      <Button type="primary" onClick={() => { setSendVersion(value => value + 1); setSendOpen(true) }}>Open bulk offer composer (2)</Button>
      <Button onClick={() => setConversationId(101)}>Asha · Email conversation</Button>
      <Button onClick={() => setConversationId(102)}>Ravi · Email conversation</Button>
      <Button onClick={() => void refresh()}>Refresh local payload</Button>
      <Button onClick={async () => { await fetch('/__fixture/reset', { method: 'POST' }); setLastJob(null); setConversationId(null); setSendOpen(false); await refresh() }}>Reset fixture memory</Button>
      <a href="/__fixture/sample.pdf?download=1" download="LOCAL-extra-attachment.pdf">Download sample attachment</a>
    </Space>
    <Space wrap><Tag color="green">Real emails: 0</Tag><Tag color="green">Production writes: 0</Tag><Tag>Copies: manager@example.invalid</Tag><Tag>Blind copies: hr@example.invalid</Tag></Space>
    {lastJob && <Alert style={{ marginTop: 12 }} type="success" showIcon message={`LOCAL mock queue created: ${lastJob.total} individual offers`} description="Open either conversation to inspect the personalized queued message, copies, released PDF and additional attachment." />}
    <h2 style={{ fontSize: 17, marginTop: 24 }}>Read-only request payloads</h2>
    <p>Inspect each mocked submission after queuing. The request includes separate roster IDs, release IDs, selected documents, Cc/Bcc, subject, HTML body and secured draft ID.</p>
    <pre data-testid="local-submission-payload" style={{ background: '#fff', border: '1px solid #d0d5dd', borderRadius: 8, padding: 16, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 }}>{JSON.stringify(state?.submissions || [], null, 2)}</pre>
    <details><summary>Local API calls / queues / conversation state</summary><pre style={{ background: '#fff', padding: 16, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 11 }}>{JSON.stringify(state, null, 2)}</pre></details>
    {sendOpen && <RecruitmentOfferMail key={`bulk:${sendVersion}`} clientId={55} ids={ids} retryFailed={false} onClose={() => setSendOpen(false)} onQueued={job => { setLastJob(job); setSendOpen(false); void refresh() }} />}
    {conversationId && <RecruitmentMailConversation key={`thread:${conversationId}`} clientId={55} sourceId={conversationId} onClose={() => { setConversationId(null); void refresh() }} />}
  </main>
}
createRoot(document.getElementById('root')!).render(<ConfigProvider theme={theme}><BrowserRouter><ToastProvider><LocalOfferCommunication /></ToastProvider></BrowserRouter></ConfigProvider>)
