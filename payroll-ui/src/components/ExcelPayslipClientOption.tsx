import { ClientOptionLabel } from './ClientOption'
import './ExcelPayslipClientOption.css'

export default function ExcelPayslipClientOption({ name, code, logoDataUrl, count, hasSavedBatch, badgeLabel = 'Saved batch' }: { name: string; code?: string; logoDataUrl?: string; count?: number; hasSavedBatch: boolean; badgeLabel?: string }) {
  return <ClientOptionLabel choice={{ value: '', label: name, code, logoDataUrl, count, available: hasSavedBatch, hint: hasSavedBatch ? badgeLabel : undefined }} />
}
