import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Avatar, Button, Card, Collapse, Drawer, Segmented, Spin, Tag } from 'antd'
import { ApartmentOutlined, BankOutlined, ClockCircleOutlined, EyeOutlined, FileTextOutlined, IdcardOutlined, MailOutlined, TeamOutlined, WalletOutlined } from '@ant-design/icons'
import type { Client, Component, Employee, EmployeeAuditTrail, EntityAttachment, PersonActivityEvent, WorkflowApprover, WorkLocation } from '../types/payroll'
import { getJsonResult, type ApiResult } from '../services/apiClient'
import { openAttachmentWithTicket } from '../services/attachmentService'
import { currentSalaryTemplateLabel } from '../utils/employeeSalaryTemplate'
import type { EmployeeFieldExchange } from '../utils/employeeFields'
import { useToast } from './ToastProvider'
import './EmployeeDetailsDrawer.css'

type Props = {
  employee: Employee
  clients: Client[]
  locations: WorkLocation[]
  managers: WorkflowApprover[]
  employees: Employee[]
  components: Component[]
  fieldExchange: EmployeeFieldExchange
  onClose: () => void
  onOpenMail?: () => void
}

type HiringApplication = {
  id: number
  applicationCode: string
  positionCode: string
  positionTitle: string
  sourceType: string
  jobDescriptionTitle: string
  jobDescriptionVersion?: number
  jobDescriptionSummary: string
  fromJobPosting: boolean
  resumePublicId?: string
}
type HiringDetails = {
  applications: HiringApplication[]
  documents: EntityAttachment[]
  rosterJobDescriptions: { rosterId: number; title: string }[]
  canViewHiring: boolean
}
type Fact = [label: string, value: ReactNode]

const formatAmount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 4 })
const dateOnly = (value?: string | null) => value?.slice(0, 10)
const employeeName = (employee: Employee) => `${employee.firstName} ${employee.lastName}`.trim() || employee.employeeCode
const displayFieldName = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2')

function useDetails<T>(path: string) {
  const [result, setResult] = useState<ApiResult<T | null>>()
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void getJsonResult<T | null>(path, null, { signal: controller.signal, loader: false, toast: false })
      .then(response => { if (!controller.signal.aborted) setResult(response) })
    return () => controller.abort()
  }, [path, revision])
  return { result, retry: () => { setResult(undefined); setRevision(value => value + 1) } }
}

function DetailsResult<T>({ read, error, children }: {
  read: ReturnType<typeof useDetails<T>>
  error: string
  children: (data: T) => ReactNode
}) {
  if (!read.result) return <Spin size="small" />
  if (!read.result.ok || read.result.data === null)
    return <Alert showIcon type="error" message={error} action={<Button size="small" onClick={read.retry}>Retry</Button>} />
  return <>{children(read.result.data)}</>
}

function Facts({ items }: { items: Fact[] }) {
  return <dl className="employee-details-facts">
    {items.map(([label, value], index) => <div key={`${label}:${index}`}><dt>{label}</dt><dd>{value || (value === 0 ? 0 : '—')}</dd></div>)}
  </dl>
}

function ProfileCard({ title, icon, children, wide = false }: {
  title: string; icon: ReactNode; children: ReactNode; wide?: boolean
}) {
  return <Card size="small" className={wide ? 'employee-details-card employee-details-wide' : 'employee-details-card'}
    title={<h3>{icon}{title}</h3>}>{children}</Card>
}

export default function EmployeeDetailsDrawer({ employee, clients, locations, managers, employees, components, fieldExchange, onClose, onOpenMail }: Props) {
  const { id, clientId, personalDetails: personal, paymentDetails: payment } = employee
  const name = employeeName(employee)
  const client = clients.find(row => row.id === clientId)?.name
  const location = locations.find(row => row.id === employee.workLocationId && row.clientId === clientId)
  const managerLogin = managers.find(row => row.id === employee.reportingManagerUserId && (!row.clientId || row.clientId === clientId))
  const managerEmployee = employees.find(row => row.id === employee.reportingManagerId && row.clientId === clientId)
  const status = employee.employmentStatus || (employee.isActive ? 'Active' : 'Inactive')
  const templateName = currentSalaryTemplateLabel(employee)
  const annual = formatAmount.format(employee.annualCtc)
  const notify = useToast()
  const employeeDocs = useDetails<EntityAttachment[]>(`/api/attachments?entityType=EMPLOYEE&entityId=${id}`)
  const hiring = useDetails<HiringDetails>(`/api/employees/${id}/hiring-details?clientId=${clientId}`)
  const savedAmounts = Object.entries(employee.salaryComponents ?? {}).map(([key, value]) => {
    const component = components.find(row => String(row.id) === key || row.code === key)
    return { name: component?.name || key, amount: formatAmount.format(value), rate: component?.calculationType === 'Daily Rate' }
  })
  const custom = (code: string): Fact[] => fieldExchange.fields.filter(row => row.infotypeCode === code)
    .map(row => [row.field.label, fieldExchange.values[id]?.[row.code]])
  const extraFields = fieldExchange.fields.filter(row => !['0000', '0001', '0002', '0006', '0008', '0009'].includes(row.infotypeCode))
  const preview = async (publicId: string) => {
    const response = await openAttachmentWithTicket(publicId, 'Preview')
    if (!response.ok || !response.data) notify(response.error || 'The file could not be opened.', 'error')
  }

  return <Drawer open className="employee-details-drawer" title="All Details" width="min(1160px, 100vw)"
    onClose={onClose} extra={onOpenMail && <Button size="small" icon={<MailOutlined aria-hidden />} onClick={onOpenMail}>Mailbox</Button>}
    footer={<Button onClick={onClose}>Close</Button>}>
    <section className="employee-details-summary" aria-label="Employee overview">
      <div className="employee-details-identity">
        <Avatar size={46}>{name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}</Avatar>
        <div><h2>{name}</h2><div className="employee-details-meta">{[employee.employeeCode, client, employee.designation].filter(Boolean).join(' · ')}</div></div>
        <Tag color={employee.isActive ? 'green' : 'default'}>{status}</Tag>
      </div>
      <Facts items={[[ 'Department', employee.department ], [ 'Work location', location?.name ], [ 'Salary template', templateName ], [ 'Annual CTC', annual ]]} />
    </section>
    <div className="employee-details-grid">
      <ProfileCard title="Employment" icon={<IdcardOutlined aria-hidden />}>
        <Facts items={[[ 'Employee ID', id ], [ 'Employee code', employee.employeeCode ], [ 'Date of joining', dateOnly(employee.dateOfJoining) ],
          [ 'Employment status', status ], [ 'Last working date', dateOnly(employee.lastWorkingDate) ], [ 'ESS access', employee.portalAccess ? 'Enabled' : 'Disabled' ], ...custom('0000')]} />
      </ProfileCard>
      <ProfileCard title="Organizational Assignment" icon={<ApartmentOutlined aria-hidden />}>
        <Facts items={[[ 'Client', client ], [ 'Department', employee.department ], [ 'Designation', employee.designation ], [ 'Grade', employee.grade ],
          [ 'Employee type', personal?.employmentType ], [ 'Employee category', personal?.skillCategory ], [ 'Work location', location?.name ],
          [ 'Reporting manager', managerLogin?.displayName || managerLogin?.email || (managerEmployee && employeeName(managerEmployee)) ], ...custom('0001')]} />
      </ProfileCard>
      <ProfileCard title="Personal Data" icon={<IdcardOutlined aria-hidden />}>
        <Facts items={[[ 'First name', employee.firstName ], [ 'Last name', employee.lastName ], [ 'Gender', employee.gender ],
          [ 'Date of birth', dateOnly(personal?.dateOfBirth) ], [ 'Work email', employee.workEmail ], [ 'Mobile', personal?.mobile ],
          [ 'PAN', personal?.panNumber ], [ 'Aadhaar', personal?.aadhaarNumber ], [ 'UAN', personal?.uanNumber ], [ 'ESIC number', personal?.esicNumber ], ...custom('0002')]} />
      </ProfileCard>
      <ProfileCard title="Addresses" icon={<ApartmentOutlined aria-hidden />}>
        <Facts items={[[ 'Address', personal?.address ], [ 'Correspondence address', personal?.correspondenceAddress ], [ 'Permanent address', personal?.permanentAddress ],
          [ 'City', personal?.city ], [ 'District', personal?.district ], [ 'State', personal?.state ], ...custom('0006')]} />
      </ProfileCard>
      <ProfileCard title="Basic Pay" icon={<WalletOutlined aria-hidden />}>
        <Facts items={[[ 'Salary template', templateName ], [ 'Annual CTC', annual ], [ 'Monthly CTC', formatAmount.format(employee.annualCtc / 12) ], ...custom('0008')]} />
        {!!savedAmounts.length && <Collapse size="small" className="employee-details-collapse">
          <Collapse.Panel key="components" header="Saved component amounts and rates">
            <Facts items={savedAmounts.map(row => [row.name, row.rate ? `${row.amount} / day` : row.amount])} />
          </Collapse.Panel>
        </Collapse>}
      </ProfileCard>
      <ProfileCard title="Bank Details" icon={<BankOutlined aria-hidden />}>
        <Facts items={[[ 'Bank name', payment?.bankName ], [ 'Account number', payment?.bankAccountNo ], [ 'IFSC', payment?.ifscCode ],
          [ 'Payment mode', payment?.paymentMode ], ...custom('0009')]} />
      </ProfileCard>
      {!!extraFields.length && <ProfileCard title="Additional Profile Fields" icon={<IdcardOutlined aria-hidden />} wide>
        <Facts items={extraFields.map(row => [row.field.label, fieldExchange.values[id]?.[row.code]])} />
      </ProfileCard>}
      <ProfileCard title="Hiring Source" icon={<TeamOutlined aria-hidden />} wide>
        <DetailsResult read={hiring} error="Hiring details could not be loaded.">{data => data.applications.length || data.rosterJobDescriptions.length
          ? <div className="employee-details-records">{data.applications.map(application => {
            const resume = data.documents.find(file => file.publicId === application.resumePublicId)
            return <article className="employee-details-record" key={application.id}>
              <Facts items={[[ 'Application', application.applicationCode ], [ 'Position', [application.positionTitle, application.positionCode].filter(Boolean).join(' · ') ],
                [ 'Source', application.sourceType ], [ application.fromJobPosting ? 'Job description' : 'Position’s approved job description',
                  [application.jobDescriptionTitle, application.jobDescriptionVersion ? `v${application.jobDescriptionVersion}` : ''].filter(Boolean).join(' · ') ]]} />
              {application.jobDescriptionSummary && <Collapse size="small" className="employee-details-collapse">
                <Collapse.Panel key="jd" header="Job description summary"><p className="employee-details-text">{application.jobDescriptionSummary}</p></Collapse.Panel>
              </Collapse>}
              {resume && <Button size="small" icon={<EyeOutlined aria-hidden />} onClick={() => void preview(resume.publicId)}>View resume</Button>}
            </article>
          })}{data.rosterJobDescriptions.map(jd => <article className="employee-details-record" key={`roster:${jd.rosterId}`}>
            <Facts items={[[ 'Source', 'Recruitment employee list' ], [ 'Linked job description', jd.title ]]} />
          </article>)}</div> : <p className="employee-details-muted">{data.canViewHiring ? 'No recruitment hiring record is linked to this employee.' : 'Recruitment access is required to view the hiring source.'}</p>}</DetailsResult>
      </ProfileCard>
      <ProfileCard title="Documents" icon={<FileTextOutlined aria-hidden />} wide>
        <DetailsResult read={employeeDocs} error="Employee documents could not be loaded.">{files =>
          <DocumentList files={files.filter(file => file.clientId === clientId)} empty="No documents are stored on the employee record." preview={preview} />}
        </DetailsResult>
        <div className="employee-details-linked"><h4>Recruitment documents</h4>
          <DetailsResult read={hiring} error="Recruitment documents could not be loaded.">{data =>
            <DocumentList files={data.documents} empty="No linked recruitment documents are available." preview={preview} />}
          </DetailsResult>
        </div>
      </ProfileCard>
      <ProfileCard title="Employee History" icon={<ClockCircleOutlined aria-hidden />} wide>
        <EmployeeHistory employeeId={id} clientId={clientId} locations={locations} />
      </ProfileCard>
    </div>
  </Drawer>
}

function DocumentList({ files, empty, preview }: { files: EntityAttachment[]; empty: string; preview: (id: string) => Promise<void> }) {
  if (!files.length) return <p className="employee-details-muted">{empty}</p>
  return <ul className="employee-details-records">{files.map(file => <li className="employee-details-file" key={file.publicId}>
    <FileTextOutlined aria-hidden />
    <div><strong>{file.fieldLabel || file.attributeName || file.originalFileName}</strong><small>{file.originalFileName}</small></div>
    {file.verificationStatus && <Tag>{file.verificationStatus}</Tag>}
    <Button size="small" icon={<EyeOutlined aria-hidden />} aria-label={`View ${file.originalFileName}`} onClick={() => void preview(file.publicId)}>View</Button>
  </li>)}</ul>
}

function EmployeeHistory({ employeeId, clientId, locations }: { employeeId: number; clientId: number; locations: WorkLocation[] }) {
  const [view, setView] = useState<string | number>('Changes')
  return <>
    <Segmented size="small" aria-label="Employee history view" options={['Changes', 'Activity']} value={view} onChange={setView} />
    {view === 'Changes' ? <ProfileChanges employeeId={employeeId} clientId={clientId} locations={locations} />
      : <ProfileActivity employeeId={employeeId} clientId={clientId} />}
  </>
}

function ProfileChanges({ employeeId, clientId, locations }: { employeeId: number; clientId: number; locations: WorkLocation[] }) {
  const history = useDetails<EmployeeAuditTrail[]>(`/api/employees/${employeeId}/audit`)
  const label = (field: string) => field.toLowerCase() === 'worklocationid' ? 'Work location' : displayFieldName(field)
  const value = (field: string, text: string) => field.toLowerCase() === 'worklocationid'
    ? locations.find(row => row.id === Number(text) && row.clientId === clientId)?.name || (Number(text) > 0 ? `Location #${text}` : '—') : text || '—'
  return <DetailsResult read={history} error="Employee changes could not be loaded.">{rows => <HistoryList
    entries={rows.map(row => ({
      key: String(row.id), title: [label(row.fieldName), row.actionType].filter(Boolean).join(' · '),
      content: `${value(row.fieldName, row.oldValue)} → ${value(row.fieldName, row.newValue)}`,
      date: dateOnly(row.effectiveFrom) || dateOnly(row.changedAt), actor: row.changedBy,
    }))} empty="No employee profile changes are recorded." />}</DetailsResult>
}

function ProfileActivity({ employeeId, clientId }: { employeeId: number; clientId: number }) {
  const history = useDetails<PersonActivityEvent[]>(`/api/employees/${employeeId}/activity-360`)
  return <DetailsResult read={history} error="Employee activity could not be loaded.">{rows => <HistoryList
    entries={rows.filter(row => row.clientId === clientId).map(row => ({
      key: `${row.resourceType}:${row.eventType}:${row.id}`, title: row.eventTitle, content: row.eventSummary,
      date: dateOnly(row.occurredAt), actor: row.actorName,
    }))} empty="No employee activity is recorded." />}</DetailsResult>
}

function HistoryList({ entries, empty }: { entries: { key: string; title: string; content: string; date?: string; actor?: string }[]; empty: string }) {
  const [visible, setVisible] = useState(8)
  return entries.length ? <>
    <ol className="employee-details-records employee-details-history">{entries.slice(0, visible).map(entry => <li className="employee-details-record" key={entry.key}>
      <div><strong>{entry.title}</strong><small>{[entry.date, entry.actor].filter(Boolean).join(' · ')}</small></div>
      <p className="employee-details-text">{entry.content}</p>
    </li>)}</ol>
    {entries.length > visible && <Button size="small" onClick={() => setVisible(count => count + 8)}>Show more history</Button>}
  </> : <p className="employee-details-muted">{empty}</p>
}
