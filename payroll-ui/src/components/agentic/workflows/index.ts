import type { RecruitmentAgenticTaskId } from '../../../utils/recruitmentAgentic'
import type { InlineWorkflowContext, InlineWorkflowResult } from '../inlineWorkflow'

export async function runRecruitmentInlineWorkflow(task: RecruitmentAgenticTaskId, ctx: InlineWorkflowContext): Promise<InlineWorkflowResult> {
  if (task === 'pipeline-setup') return (await import('./recruitmentPipelineWorkflow')).runRecruitmentPipelineWorkflow(ctx)
  if (task === 'offer-templates') return (await import('./recruitmentOfferTemplateWorkflow')).runRecruitmentOfferTemplateWorkflow(ctx)
  if (['resumes', 'application', 'screening', 'interview', 'feedback', 'interview-decision', 'bulk-resume-bank', 'bulk-ats', 'bulk-interviews', 'bulk-candidate-return'].includes(task))
    return (await import('./recruitmentCandidateWorkflow')).runRecruitmentCandidateWorkflow(task, ctx)
  if (['negotiation', 'offers', 'offer-release', 'documents', 'joining', 'final-offer', 'onboarding', 'roster-onboarding', 'bulk-offer-import', 'bulk-offer-update', 'bulk-offer-release', 'approvals'].includes(task))
    return (await import('./recruitmentClosingWorkflow')).runRecruitmentClosingWorkflow(task, ctx)
  return (await import('./recruitmentPlanningWorkflow')).runRecruitmentPlanningWorkflow(task, ctx)
}
