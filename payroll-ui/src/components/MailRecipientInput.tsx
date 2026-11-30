import { useEffect, useRef, useState } from 'react'
import { Select, Spin } from 'antd'
import type { MailRecipientLookup, MailRecipientSuggestion } from '../types/mailWorkspace'
import { normalizeMailRecipients } from '../utils/mailWorkspace'
import './MailRecipientInput.css'

export function recipientSuggestionOptions(items: MailRecipientSuggestion[], excluded: string[] = []) {
  const seen = new Set(excluded.map(value => value.trim().toLowerCase()))
  return items.flatMap(item => {
    if (!item || typeof item.email !== 'string') return []
    const email = item.email?.trim().toLowerCase()
    if (!email || email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email) || seen.has(email)) return []
    seen.add(email)
    const name = typeof item.displayName === 'string' ? item.displayName.trim() : ''
    return [{ value: email, label: name && name.toLowerCase() !== email ? `${name} <${email}>` : email }]
  })
}

// Suggestions are optional and scoped by the caller. Free-form addresses and
// pasted lists continue to work when the directory is unavailable or empty.
export default function MailRecipientInput({ label, scopeKey, value, onChange, loadSuggestions, excluded = [], disabled = false, placeholder = 'Add email addresses' }: {
  label: string; scopeKey: string; value: string[]; onChange: (values: string[]) => void
  loadSuggestions?: MailRecipientLookup; excluded?: string[]; disabled?: boolean; placeholder?: string
}) {
  const [input, setInput] = useState({ scope: scopeKey, focused: false, query: '' })
  const { focused, query } = input.scope === scopeKey ? input : { focused: false, query: '' }
  const updateInput = (changes: { focused?: boolean; query?: string }) => setInput(previous => ({ ...(previous.scope === scopeKey ? previous : { scope: scopeKey, focused: false, query: '' }), ...changes }))
  const [result, setResult] = useState<{ key: string; provider?: MailRecipientLookup; items: MailRecipientSuggestion[]; loading: boolean; failed: boolean }>({ key: '', items: [], loading: false, failed: false })
  const sequence = useRef(0)
  const search = query.trim().slice(0, 200), requestKey = `${scopeKey}:${search}`
  useEffect(() => {
    const token = ++sequence.current
    if (disabled || !focused || !loadSuggestions) { setResult({ key: requestKey, provider: loadSuggestions, items: [], loading: false, failed: false }); return }
    setResult({ key: requestKey, provider: loadSuggestions, items: [], loading: true, failed: false })
    const timer = window.setTimeout(() => {
      void Promise.resolve().then(() => loadSuggestions(search, 25)).then(response => {
        if (token !== sequence.current) return
        setResult({ key: requestKey, provider: loadSuggestions, items: response.ok && Array.isArray(response.data?.items) ? response.data.items : [], loading: false, failed: !response.ok })
      }).catch(() => { if (token === sequence.current) setResult({ key: requestKey, provider: loadSuggestions, items: [], loading: false, failed: true }) })
    }, search ? 250 : 100)
    return () => { sequence.current++; window.clearTimeout(timer) }
  }, [scopeKey, search, focused, disabled, loadSuggestions])
  const current = result.key === requestKey && result.provider === loadSuggestions ? result : { items: [], loading: false, failed: false }
  return <Select aria-label={label} mode="tags" tokenSeparators={[',', ';']} suffixIcon={null} value={value} disabled={disabled}
    placeholder={placeholder} filterOption={false} optionLabelProp="value" popupClassName="mail-recipient-suggestions"
    options={recipientSuggestionOptions(current.items, [...value, ...excluded])} loading={current.loading} searchValue={query}
    onFocus={() => { if (!disabled) updateInput({ focused: true }) }} onBlur={() => updateInput({ focused: false })} onSearch={next => { if (!disabled) updateInput({ focused: true, query: next }) }}
    onChange={values => { if (!disabled) { onChange(normalizeMailRecipients(values)); updateInput({ query: '' }) } }}
    notFoundContent={current.loading ? <Spin size="small" /> : current.failed ? <span className="mail-recipient-suggestion-hint">Suggestions are unavailable. You can still enter an email address.</span> : null} />
}
