import { createContext, useContext, useEffect, useRef } from 'react'
import type { PayrollAgenticTaskId, PayrollToolReceipt, PayrollToolRequest } from '../../utils/payrollAgentic'

export type PayrollPageScope = { clientId: number; task?: PayrollAgenticTaskId; period?: string; enabled?: boolean; onClientChange?: (id: number) => void; refresh?: () => void }
export type PayrollNativeState = { dirty?: boolean; busy?: boolean; locked?: boolean }
export const PayrollPageContext = createContext<((scope: PayrollPageScope) => () => void) | null>(null)
export const PayrollNativeToolContext = createContext<(PayrollToolRequest & { done: () => void; open: (request: PayrollToolRequest) => Promise<PayrollToolReceipt>; reportState: (state: PayrollNativeState, owner: symbol) => void }) | null>(null)
export const usePayrollNativeTool = () => useContext(PayrollNativeToolContext)
export function usePayrollNativeState(state: PayrollNativeState) {
  const report = usePayrollNativeTool()?.reportState
  const owner = useRef(Symbol())
  useEffect(() => { report?.(state, owner.current); return () => report?.({}, owner.current) }, [report, state.dirty, state.busy, state.locked])
}
export function usePayrollAgenticPage(scope: PayrollPageScope) {
  const register = useContext(PayrollPageContext), embedded = usePayrollNativeTool()
  const current = useRef(scope); current.current = scope
  useEffect(() => {
    if (!register || embedded || scope.enabled === false) return
    return register({ clientId: scope.clientId, task: scope.task, period: scope.period, onClientChange: id => current.current.onClientChange?.(id), refresh: () => current.current.refresh?.() })
  }, [register, embedded, scope.clientId, scope.task, scope.period, scope.enabled])
}
