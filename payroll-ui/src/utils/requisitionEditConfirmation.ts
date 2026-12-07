export type RequisitionEditImpact = { hasPublishedJobs: boolean }

export async function reviewRequisitionEdit(id: number, readImpact: (id: number) => Promise<{ ok: boolean; data: RequisitionEditImpact | null; error?: string }>, confirm: () => Promise<boolean>) {
  const impact = await readImpact(id)
  if (!impact.ok || !impact.data) return { proceed: false, confirmed: false, error: impact.error || 'Could not check whether this request is published. Retry before saving.' }
  if (!impact.data.hasPublishedJobs) return { proceed: true, confirmed: false, error: '' }
  const accepted = await confirm()
  return { proceed: accepted, confirmed: accepted, error: '' }
}
