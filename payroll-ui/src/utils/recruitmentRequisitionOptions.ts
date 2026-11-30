import type { Drop, Employee, WorkLocation } from '../types/payroll'

export type RecruitmentRequisitionMasters = { hiringTypes: string[]; positionCategories: string[]; experienceRanges: string[]; priorities: string[] }
const unique = (values: Array<string | null | undefined>) => [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))]

/** The normal RFR editor and its chat questions use the same client-scoped values. */
export function buildRecruitmentRequisitionOptions(clientId: number, dropdowns: Drop[], employees: Employee[], locations: WorkLocation[], masters: RecruitmentRequisitionMasters) {
  const values = (type: string) => dropdowns.filter(row => row.isActive && row.type.toLowerCase() === type.toLowerCase() && (!row.clientId || !clientId || row.clientId === clientId)).map(row => row.value)
  return {
    department: unique([...values('Department'), ...employees.filter(row => !clientId || row.clientId === clientId).map(row => row.department)]),
    businessUnit: unique(values('Business Unit')), costCenter: unique(values('Cost Center')),
    employmentType: unique([...values('Employment Type'), 'Contractual', 'Permanent', 'Contract', 'Intern']),
    hiringType: unique([...values('Hiring Type'), ...masters.hiringTypes, 'Contractual']),
    positionCategory: unique([...values('Position Category'), ...masters.positionCategories]),
    experienceRange: unique([...values('Experience Range'), ...masters.experienceRanges]),
    hiringPriority: unique([...values('Assignment Priority'), ...masters.priorities, 'Low', 'Normal', 'High', 'Critical']),
    workMode: unique([...values('Work Mode'), 'Office', 'Hybrid', 'Remote']),
    currency: unique([...values('Currency'), 'INR', 'USD', 'EUR', 'GBP']),
    sourceType: unique([...values('Recruitment Request Source Type'), 'Formal Approval Letter', 'Hiring Initiation Email', 'Job Description', 'Modified Job Description', 'Client Work Order', 'Other']),
    externalApprovalStatus: unique([...values('Client Approval Status'), 'Approved for Hiring', 'Hiring Initiated', 'JD Received', 'JD Awaited', 'Pending Client Confirmation', 'Not Available']),
    jobLocation: unique(locations.filter(row => row.isActive && (!clientId || row.clientId === clientId)).flatMap(row => [row.name, [row.city, row.state].filter(Boolean).join(', ')])),
  }
}
