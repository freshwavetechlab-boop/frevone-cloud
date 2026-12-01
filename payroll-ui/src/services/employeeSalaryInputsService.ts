import { getJsonResult } from './apiClient'
import { getLocationSalaryRules } from './locationSalaryRulesService'
import type { Employee, Setup } from '../types/payroll'
import type { EmployeeSalaryComponentsContext } from '../utils/employeeSalaryComponentsWorkbook'

export async function loadEmployeeSalaryInputsContext(clientId: number): Promise<EmployeeSalaryComponentsContext> {
  const options = { loader: false, toast: false, timeoutMs: 30000 }
  const [setup, employees, locationRules] = await Promise.all([
    getJsonResult<Setup | null>(`/api/setup?clientId=${clientId}&employeeSalaryInputs=true`, null, options),
    getJsonResult<Employee[]>('/api/employees', [], options),
    getLocationSalaryRules(clientId, options),
  ])
  if (!setup.ok || !setup.data || !Array.isArray(setup.data.salaryStructures) || !Array.isArray(setup.data.salaryComponents))
    throw Error(setup.error || 'Salary templates could not be loaded. Retry before downloading.')
  if (!employees.ok || !Array.isArray(employees.data)) throw Error(employees.error || 'Employees could not be loaded.')
  if (!locationRules.ok) throw Error(locationRules.error || 'Location formulas could not be checked. Retry before downloading.')
  return { clientId, setup: setup.data, employees: employees.data.filter(employee => employee.clientId === clientId), locationRules: locationRules.data }
}
