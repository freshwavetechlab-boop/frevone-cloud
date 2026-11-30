import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AppstoreOutlined, BankOutlined, ClockCircleOutlined, EditOutlined, FileTextOutlined, HomeOutlined, IdcardOutlined, LockOutlined, ReloadOutlined, SaveOutlined, SendOutlined, UndoOutlined, UserOutlined } from '@ant-design/icons'
import type { LoadState, ProfileData, SaveProfileData, User } from '../types'
import { essApi } from '../services/essApi'
import { initials, showToast } from '../utils/ui'
import { ProfileAdditionalFields } from '../components/ProfileAdditionalFields'
import { ProfileDocuments } from '../components/ProfileDocuments'
import '../ProfileWorkspace.css'

export function ProfilePage({ user }: { user: User }) {
  const [profile, setProfile] = useState<ProfileData | null>(null)
  const [form, setForm] = useState<SaveProfileData | null>(null)
  const [state, setState] = useState<LoadState>('loading')
  const [saving, setSaving] = useState(false)
  const [editReason, setEditReason] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [documentsBusy, setDocumentsBusy] = useState(false)
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({})

  const load = useCallback(async () => {
    setState('loading')
    try {
      const data = await essApi.profile()
      setProfile(data)
      setForm(data ? toForm(data) : null)
      setState(data ? 'ready' : 'error')
    } catch {
      setState('error')
    }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load, user.email])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ess:page-title', { detail: { section: 'Home', title: 'My profile' } }))
  }, [])

  useEffect(() => {
    if (profile?.editStatus !== 'Pending approval') return
    const refresh = () => { if (!document.hidden) void essApi.profile().then(data => { setProfile(data); if (data) setForm(toForm(data)) }).catch(() => {}) }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [profile?.editStatus])
  const requestEdit = async () => {
    if (!editReason.trim()) return showToast('Please enter why you need to edit your profile.', 'error')
    setRequesting(true)
    try { setProfile(await essApi.requestProfileEdit(editReason.trim())); setEditReason(''); showToast('Edit request sent to your approver.', 'success') }
    catch (error) { showToast(error instanceof Error ? error.message : 'Unable to request edit access.', 'error') }
    finally { setRequesting(false) }
  }
  const set = <K extends keyof SaveProfileData>(key: K, value: SaveProfileData[K]) => setForm(current => current ? { ...current, [key]: value } : current)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!form || !profile?.canEdit || documentsBusy || saving) return
    setSaving(true)
    try {
      const saved = await essApi.saveProfile(form)
      setProfile(saved)
      setForm(toForm(saved))
      showToast('Profile saved. Editing is now locked; request approval for any further changes.', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to update profile.', 'error')
    } finally {
      setSaving(false)
    }
  }

  if (state === 'loading') return <section className="feature-page profile-workspace-state"><div className="empty-work"><span>Loading your profile...</span></div></section>
  if (state === 'error' || !profile || !form) return <section className="feature-page profile-workspace-state"><div className="empty-work"><b>Profile is unavailable.</b><span>Your account may not yet be linked to an active employee record. Contact HR for assistance.</span></div></section>
  const fields = [['Department', profile.department || 'Not assigned'], ['Work location', profile.workLocation || 'Not assigned'], ['Attendance office', profile.attendanceOffice || 'Not configured'], ['Joining date', profile.dateOfJoining ? new Date(profile.dateOfJoining).toLocaleDateString('en-IN') : 'Not available'], ['Reporting manager', profile.reportingManager.trim() || 'Not assigned']]
  const pendingApproval = profile.editStatus === 'Pending approval'
  const jumpToSection = (section: string) => sectionRefs.current[section]?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  return <form className="profile-page profile-edit-page ess-profile-workspace" onSubmit={save}>
    <section className="profile-overview" aria-label="Employment details">
      <div className="profile-head">
      <span>{initials(`${profile.firstName} ${profile.lastName}`)}</span>
      <div><h3>{`${profile.firstName} ${profile.lastName}`.trim()}</h3><p>{profile.employeeCode} / {profile.designation || 'Employee'}</p></div>
      <small className={profile.canEdit ? 'profile-edit-badge on' : 'profile-edit-badge'}>{profile.canEdit ? 'One save available' : profile.editStatus || 'Locked'}</small>
      </div>
      <div className="profile-grid readonly">{fields.map(([label, value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>
    </section>
    <section className={`profile-form-section profile-edit-access ${profile.canEdit ? 'can-edit' : pendingApproval ? 'pending' : ''}`} aria-labelledby="profile-edit-access-title">
      <div className="profile-access-summary">
        <span className="profile-access-icon" aria-hidden="true">{profile.canEdit ? <EditOutlined /> : pendingApproval ? <ClockCircleOutlined /> : <LockOutlined />}</span>
        <div><h4 id="profile-edit-access-title">{profile.canEdit ? 'Editing available' : pendingApproval ? 'Awaiting approval' : 'Profile locked'}</h4><p>{profile.canEdit ? 'Complete your details and upload the required documents before saving. One successful save locks editing again.' : pendingApproval ? 'Your edit request is pending approval. This page checks the status automatically.' : 'Your profile is locked. Request edit access for one more save.'}</p></div>
        {!profile.canEdit && <button type="button" className="secondary" onClick={() => void load()}><ReloadOutlined /> Refresh edit status</button>}
      </div>
      {profile.canRequestEdit && <div className="profile-edit-request"><label><span>Reason for editing</span><textarea aria-label="Reason for editing" rows={2} maxLength={1000} placeholder="Describe the details you need to update" value={editReason} onChange={event => setEditReason(event.target.value)} /></label><button type="button" disabled={requesting || !editReason.trim()} onClick={() => void requestEdit()}><SendOutlined />{requesting ? 'Requesting...' : 'Request edit access'}</button></div>}
    </section>
    <nav className="profile-section-nav" aria-label="Profile sections">
      <span>Jump to</span>
      <button type="button" onClick={() => jumpToSection('contact')}><UserOutlined /> Contact</button>
      <button type="button" onClick={() => jumpToSection('identity')}><IdcardOutlined /> Identity</button>
      <button type="button" onClick={() => jumpToSection('address')}><HomeOutlined /> Address</button>
      <button type="button" onClick={() => jumpToSection('bank')}><BankOutlined /> Bank</button>
      {Boolean(profile.additionalInformation?.fields.length) && <button type="button" onClick={() => jumpToSection('additional')}><AppstoreOutlined /> Additional information</button>}
      {user.employeeId && <button type="button" className="profile-jump-documents" onClick={() => jumpToSection('documents')}><FileTextOutlined /> Documents</button>}
    </nav>
    <fieldset disabled={!profile.canEdit || saving} className="profile-edit-fields">
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.contact = element }} aria-labelledby="profile-contact-title"><h4 id="profile-contact-title"><UserOutlined /> Basic and contact details</h4><div className="travel-form-grid profile-form-grid">
        <label><span>First name</span><input value={form.firstName} onChange={event => set('firstName', event.target.value)} /></label>
        <label><span>Last name</span><input value={form.lastName} onChange={event => set('lastName', event.target.value)} /></label>
        <label><span>Gender</span><select value={form.gender} onChange={event => set('gender', event.target.value)}><option value="">Select</option>{form.gender && !['Male', 'Female', 'Other'].includes(form.gender) && <option value={form.gender}>{form.gender}</option>}<option>Male</option><option>Female</option><option>Other</option></select></label>
        <label><span>Work email</span><input type="email" value={form.workEmail} onChange={event => set('workEmail', event.target.value)} /></label>
        <label><span>Date of birth</span><input type="date" value={dateInput(form.dateOfBirth)} onChange={event => set('dateOfBirth', event.target.value)} /></label>
        <label><span>Mobile</span><input value={form.mobile} onChange={event => set('mobile', event.target.value)} /></label>
      </div></section>
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.identity = element }} aria-labelledby="profile-identity-title"><h4 id="profile-identity-title"><IdcardOutlined /> Identity and statutory details</h4><div className="travel-form-grid profile-form-grid">
        <label><span>PAN</span><input value={form.panNumber} onChange={event => set('panNumber', event.target.value)} /></label>
        <label><span>Aadhaar</span><input inputMode="numeric" value={form.aadhaarNumber} onChange={event => set('aadhaarNumber', event.target.value)} /></label>
        <label><span id="profile-uan-label">UAN</span><input inputMode="numeric" maxLength={12} aria-labelledby="profile-uan-label" aria-describedby="profile-uan-help" value={form.uanNumber} onChange={event => set('uanNumber', event.target.value)} /><small id="profile-uan-help">12 digits, if allotted. Check your EPFO record before saving.</small></label>
        <label><span id="profile-esic-label">ESIC number</span><input inputMode="numeric" maxLength={10} aria-labelledby="profile-esic-label" aria-describedby="profile-esic-help" value={form.esicNumber} onChange={event => set('esicNumber', event.target.value)} /><small id="profile-esic-help">10 digits, if allotted.</small></label>
      </div></section>
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.address = element }} aria-labelledby="profile-address-title"><h4 id="profile-address-title"><HomeOutlined /> Address</h4><div className="travel-form-grid profile-form-grid profile-address-grid">
        <label className="wide"><span>Current address</span><textarea value={form.address} onChange={event => set('address', event.target.value)} /></label>
        <label className="wide"><span>Correspondence address</span><textarea value={form.correspondenceAddress} onChange={event => set('correspondenceAddress', event.target.value)} /></label>
        <label className="wide"><span>Permanent address</span><textarea value={form.permanentAddress} onChange={event => set('permanentAddress', event.target.value)} /></label>
        <label><span>City</span><input value={form.city} onChange={event => set('city', event.target.value)} /></label>
        <label><span>District</span><input value={form.district} onChange={event => set('district', event.target.value)} /></label>
        <label><span>State</span><input value={form.state} onChange={event => set('state', event.target.value)} /></label>
      </div></section>
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.bank = element }} aria-labelledby="profile-bank-title"><h4 id="profile-bank-title"><BankOutlined /> Bank details</h4><div className="travel-form-grid profile-form-grid">
        <label><span>Bank name</span><input value={form.bankName} onChange={event => set('bankName', event.target.value)} /></label>
        <label><span>Account number</span><input value={form.bankAccountNo} onChange={event => set('bankAccountNo', event.target.value)} /></label>
        <label><span>IFSC</span><input value={form.ifscCode} onChange={event => set('ifscCode', event.target.value)} /></label>
        <label><span>Payment mode</span><select value={form.paymentMode} onChange={event => set('paymentMode', event.target.value)}><option value="">Select</option><option>Bank Transfer</option><option>Cheque</option><option>Cash</option></select></label>
      </div></section>
      {Boolean(profile.additionalInformation?.fields.length) && <div className="profile-section-anchor profile-additional-group" ref={element => { sectionRefs.current.additional = element }}><ProfileAdditionalFields information={profile.additionalInformation} employeeId={user.employeeId!} clientId={profile.clientId} values={form.additionalFields} onChange={(code, value) => set('additionalFields', [...form.additionalFields.filter(field => field.code !== code), { code, value }])} /></div>}
    </fieldset>
    {user.employeeId && <div className="profile-section-anchor profile-document-group" ref={element => { sectionRefs.current.documents = element }}><ProfileDocuments employeeId={user.employeeId} clientId={profile.clientId} canEdit={profile.canEdit && !saving} onBusyChange={setDocumentsBusy} /></div>}
    {profile.canEdit && <div className="profile-actions"><span><LockOutlined /> One successful save locks editing again.</span><div><button type="button" className="secondary" disabled={saving} onClick={() => setForm(toForm(profile))}><UndoOutlined /> Reset</button><button disabled={saving || documentsBusy}><SaveOutlined />{saving ? 'Saving...' : 'Save profile and lock editing'}</button></div></div>}
  </form>
}

function toForm(profile: ProfileData): SaveProfileData {
  return {
    additionalFields: Object.entries(Object.values(profile.additionalInformation?.values || {})[0] || {}).map(([code, value]) => ({ code, value })),
    firstName: profile.firstName || '',
    lastName: profile.lastName || '',
    gender: profile.gender || '',
    workEmail: profile.workEmail || '',
    dateOfBirth: dateInput(profile.dateOfBirth),
    mobile: profile.mobile || '',
    panNumber: profile.panNumber || '',
    aadhaarNumber: profile.aadhaarNumber || '',
    uanNumber: profile.uanNumber || '',
    esicNumber: profile.esicNumber || '',
    address: profile.address || '',
    correspondenceAddress: profile.correspondenceAddress || '',
    permanentAddress: profile.permanentAddress || '',
    city: profile.city || '',
    district: profile.district || '',
    state: profile.state || '',
    bankName: profile.bankName || '',
    bankAccountNo: profile.bankAccountNo || '',
    ifscCode: profile.ifscCode || '',
    paymentMode: profile.paymentMode || '',
  }
}

function dateInput(value: string) {
  return value ? String(value).slice(0, 10) : ''
}
