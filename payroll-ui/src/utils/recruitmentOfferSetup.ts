import { agenticResolvedValue, type AgenticAnswers, type AgenticQuestion } from '../components/agentic/agenticFlow'
import type { AgenticOfferSuggestions, OfferSetupGroup, OfferSetupGroupPlan, OfferSetupOptions, OfferSetupPipelineChoice } from '../services/recruitmentOfferSetupService'

const value = (answers: AgenticAnswers, question: string, field = 'answer', fallback: string | number = '') => {
  const answer = answers[question]?.[field]
  return answer ? agenticResolvedValue(answer) ?? fallback : fallback
}
const id = (group: OfferSetupGroup, suffix: string) => `group:${group.key}:${suffix}`
export const offerSetupValue = value
export type OfferSetupGroupDefaults = Record<string, { title?: string; description?: string; openings?: number; existingJdId?: number; existingJdExplicit?: boolean }>

export function selectedExistingDefault(options: OfferSetupOptions, answers: AgenticAnswers, group: OfferSetupGroup) {
  const selected = String(value(answers, 'work-order'))
  const workOrderId = /^existing:\d+$/.test(selected) ? Number(selected.slice(9)) : 0
  if (!workOrderId || !options.workOrders.some(order => order.id === workOrderId) || !group.workLocationId || group.workLocationId <= 0) return undefined
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()
  const matching = group.existingJds.filter(jd => jd.workLocationId === group.workLocationId && jd.workOrderId === workOrderId
    && typeof jd.project === 'string' && normalize(jd.project) === normalize(group.project))
  return matching.length === 1 ? matching[0] : undefined
}

function defaultExistingId(options: OfferSetupOptions, answers: AgenticAnswers, group: OfferSetupGroup, defaults: OfferSetupGroupDefaults) {
  const saved = defaults[group.key]
  if (saved) {
    if (!saved.existingJdId) return undefined
    if (saved.existingJdExplicit) return saved.existingJdId
  }
  return selectedExistingDefault(options, answers, group)?.id
}

function existingJdLabel(jd: OfferSetupGroup['existingJds'][number]) {
  return [jd.title, jd.workLocation || (jd.workLocationId ? `Location ${jd.workLocationId}` : 'Location not recorded'),
    jd.project === undefined ? 'Project not recorded' : jd.project || 'No project', jd.workOrderId ? `Work order ${jd.workOrderId}` : 'Work order not recorded'].join(' · ')
}

export function offerSetupMode(answers: AgenticAnswers, group: OfferSetupGroup): 'Historical' | 'Active' {
  const overall = value(answers, 'purpose', 'answer', 'Historical')
  return (overall === 'Mixed' ? value(answers, id(group, 'purpose'), 'answer', 'Historical') : overall) === 'Active' ? 'Active' : 'Historical'
}

export function offerSetupPipeline(clientId: number, options: OfferSetupOptions, answers: AgenticAnswers): OfferSetupPipelineChoice {
  const own = options.pipelines.filter(pipeline => pipeline.clientId === clientId)
  const mode = String(value(answers, 'pipeline-mode', 'answer', own.length ? 'Existing' : options.canConfigurePipelines ? 'Standard' : 'Skip'))
  if (mode === 'Existing') return { mode, pipelineVersionId: Number(value(answers, 'pipeline-existing', 'answer', own[0]?.versionId || 0)) || undefined }
  if (mode === 'Skip') return { mode }
  const name = String(value(answers, 'pipeline-name', 'answer', `${options.clientName} Hiring Journey`))
  if (mode === 'Copy') {
    const source = options.pipelines.find(pipeline => pipeline.versionId === Number(value(answers, 'pipeline-source')))
    return { mode, sourcePipelineId: source?.id, sourceVersionId: source?.versionId, name }
  }
  return { mode: 'Standard', name }
}

export function offerSetupGroups(options: OfferSetupOptions, answers: AgenticAnswers, suggestions?: AgenticOfferSuggestions | null, defaults: OfferSetupGroupDefaults = {}): OfferSetupGroupPlan[] {
  return options.groups.map(group => {
    const saved = defaults[group.key], existingJd = defaultExistingId(options, answers, group, defaults)
    const jd = String(value(answers, id(group, 'jd'), 'answer', existingJd ? `existing:${existingJd}` : 'New'))
    const ai = suggestions?.groups.find(item => item.key === group.key)
    return { key: group.key, sourceRows: group.sourceRows,
      ...(jd.startsWith('existing:') ? { existingJdId: Number(jd.slice(9)) } : {
        title: String(value(answers, id(group, 'name'), 'answer', saved?.title || ai?.jdNames[0] || group.suggestedJdName)),
        description: String(value(answers, id(group, 'description'), 'answer', saved?.description || '')),
      }),
      openings: Number(value(answers, id(group, 'openings'), 'answer', saved?.openings ?? group.candidateCount)),
      mode: offerSetupMode(answers, group), publish: offerSetupMode(answers, group) === 'Active' && value(answers, 'publish', 'answer', 'No') === 'Yes',
    }
  })
}

export function freezeOfferSetupDefaults(options: OfferSetupOptions, answers: AgenticAnswers, suggestions?: AgenticOfferSuggestions | null, previous: OfferSetupGroupDefaults = {}): OfferSetupGroupDefaults {
  return Object.fromEntries(offerSetupGroups(options, answers, suggestions, previous).map(({ key, title, description, openings, existingJdId }) => {
    const directChoice = answers[`group:${key}:jd`]
    const explicit = directChoice ? String(value(answers, `group:${key}:jd`)).startsWith('existing:') : previous[key]?.existingJdExplicit || false
    return [key, { title, description, openings, existingJdId, existingJdExplicit: explicit }]
  }))
}

export function offerSetupQuestions(clientId: number, options: OfferSetupOptions, suggestions?: AgenticOfferSuggestions | null, accepted: AgenticAnswers = {}, defaults: OfferSetupGroupDefaults = {}): AgenticQuestion[] {
  if (!options.canCreateHiring) return [{ id: 'save-only', title: 'Save the reviewed profiles?', description: 'Hiring setup can be completed later by a user with the required access.', fields: [] }]
  const own = options.pipelines.filter(pipeline => pipeline.clientId === clientId)
  const questions: AgenticQuestion[] = []
  if (own.length > 1) questions.push({ id: 'pipeline-existing', title: 'Which hiring journey should these candidates follow?', fields: [{ id: 'answer', label: 'Hiring journey', kind: 'search', choices: own.map(item => ({ value: String(item.versionId), label: item.name })), suggestedValue: String(own[0].versionId) }] })
  if (!own.length) {
    questions.push({ id: 'pipeline-mode', title: 'This client has no hiring journey yet. How would you like to start?', fields: [{ id: 'answer', label: 'Hiring journey setup', kind: 'choice', suggestedValue: options.canConfigurePipelines ? 'Standard' : 'Skip', choices: [
      ...(options.canConfigurePipelines ? [{ value: 'Standard', label: 'Use our standard 10-stage journey', description: 'Shared hiring stages and candidate stages, including the not-selected branch.', recommended: true },
        ...(options.pipelines.length ? [{ value: 'Copy', label: 'Copy an existing hiring journey', description: 'Choose an accessible journey and give this client its own copy.' }] : [])] : []),
      { value: 'Skip', label: 'Save profiles first', description: 'Leave hiring setup for later.' },
    ] }] })
    questions.push({ id: 'pipeline-source', title: 'Which hiring journey should we copy?', when: answers => value(answers, 'pipeline-mode', 'answer', 'Standard') === 'Copy', fields: [{ id: 'answer', label: 'Source hiring journey', kind: 'search', choices: options.pipelines.map(item => ({ value: String(item.versionId), label: `${item.name}${item.clientName ? ` · ${item.clientName}` : ''}` })) }] })
    const previousName = value(accepted, 'pipeline-name')
    const names = [...new Set([...(typeof previousName === 'string' && previousName ? [previousName] : []), ...(suggestions?.pipelineNames.slice(0, 1) || []), `${options.clientName} Hiring Journey`])]
    questions.push({ id: 'pipeline-name', title: 'What would you like to call this hiring journey?', when: answers => value(answers, 'pipeline-mode', 'answer', 'Standard') !== 'Skip', fields: [{ id: 'answer', label: 'Hiring journey name', kind: 'choice', choices: names.map((name, index) => ({ value: name, label: name, recommended: index === 0 })), suggestedValue: names[0], allowOther: true, maximumLength: 180 }] })
  }
  const usingSetup = (answers: AgenticAnswers) => options.canCreateHiring && (own.length > 0 || value(answers, 'pipeline-mode', 'answer', options.canConfigurePipelines ? 'Standard' : 'Skip') !== 'Skip')
  const acceptedOrder = String(value(accepted, 'work-order'))
  const newOrder = acceptedOrder.startsWith('new:') ? acceptedOrder : `new:${suggestions?.workOrderNames[0] || `${options.clientName} · Imported hiring`}`
  questions.push({ id: 'work-order', title: 'Which work order should these hiring groups belong to?', when: usingSetup, description: 'Choose the real order, or give this historical import its own clearly named record.', fields: [{ id: 'answer', label: 'Work order', kind: 'search', choices: [
    ...options.workOrders.map(item => ({ value: `existing:${item.id}`, label: item.label })),
    { value: newOrder, label: newOrder.slice(4) },
  ], suggestedValue: options.workOrders.length === 1 ? `existing:${options.workOrders[0].id}` : newOrder, allowOther: true, otherPlaceholder: 'Name this import / work order record', maximumLength: 180 }] })
  questions.push({ id: 'purpose', title: 'Are these past hires or is recruitment still open?', when: usingSetup, fields: [{ id: 'answer', label: 'Hiring purpose', kind: 'choice', suggestedValue: 'Historical', choices: [
    { value: 'Historical', label: 'Past hires — record their journey', description: 'Keep jobs closed to new applicants and continue onboarding.', recommended: true },
    { value: 'Active', label: 'Recruitment is still open' }, { value: 'Mixed', label: 'It differs by job group' },
  ] }] })
  if (options.groups.length > 1) questions.push({ id: 'group-review', title: `How would you like to review these ${options.groups.length} job groups?`, when: usingSetup,
    description: 'Groups use the imported role, location and project. You will review the complete summary before saving.', fields: [{ id: 'answer', label: 'Job group review', kind: 'choice', suggestedValue: 'Suggested', choices: [
      { value: 'Suggested', label: 'Use suggested names and openings for all groups', description: 'Reuse matching JDs and use each group’s candidate count for openings. Save all groups together after the summary.', recommended: true },
      { value: 'Each', label: 'Review each group', description: 'Edit the JD name, openings and optional details one group at a time.' },
    ] }] })
  const individualReview = (answers: AgenticAnswers) => usingSetup(answers) && (options.groups.length <= 1 || value(answers, 'group-review', 'answer', 'Suggested') === 'Each')
  for (const group of options.groups) {
    const context = [group.roleTitle, group.workLocation, group.project, `${group.candidateCount} candidates`].filter(Boolean).join(' · ')
    const saved = defaults[group.key], existingJd = defaultExistingId(options, accepted, group, defaults)
    const creating = (answers: AgenticAnswers) => individualReview(answers) && !String(value(answers, id(group, 'jd'), 'answer', existingJd ? `existing:${existingJd}` : 'New')).startsWith('existing:')
    if (group.existingJds.length) questions.push({ id: id(group, 'jd'), title: 'Which JD should this group use?', context, when: individualReview, fields: [{ id: 'answer', label: 'Job description', kind: 'choice', suggestedValue: existingJd ? `existing:${existingJd}` : 'New', choices: [
      ...group.existingJds.map(jd => ({ value: `existing:${jd.id}`, label: existingJdLabel(jd), recommended: jd.id === existingJd })), { value: 'New', label: 'Create a new JD' },
    ] }] })
    const ai = suggestions?.groups.find(item => item.key === group.key)
    const previousName = value(accepted, id(group, 'name'))
    const names = [...new Set([...(typeof previousName === 'string' && previousName ? [previousName] : []), ...(saved?.title ? [saved.title] : []), ...(ai?.jdNames.slice(0, 1) || []), group.suggestedJdName])].filter(Boolean)
    questions.push({ id: id(group, 'name'), title: 'What should we call this JD?', context, when: creating, fields: [{ id: 'answer', label: 'JD name', kind: 'choice', suggestedValue: names[0] || group.roleTitle, choices: names.map((name, index) => ({ value: name, label: name, recommended: index === 0 })), allowOther: true, maximumLength: 180 }] })
    questions.push({ id: id(group, 'openings'), title: 'How many total openings are there for this group?', context, when: individualReview, description: `The imported list contains ${group.candidateCount} candidates in this group.`, fields: [{ id: 'answer', label: 'Openings', kind: 'number', minimum: 1, maximum: 100000, precision: 0, suggestedValue: saved?.openings ?? group.candidateCount }] })
    questions.push({ id: id(group, 'description'), title: 'Would you like to add the JD details?', context, when: creating, optional: true, description: ai?.description ? 'AI draft — review and edit before accepting. Skip to leave the JD details blank. Publishing follows the normal JD checks.' : 'Optional for a historical record. Add the actual responsibilities or requirements you have; publishing follows the normal JD checks.', fields: [{ id: 'answer', label: 'JD details', kind: 'text', multiline: true, maximumLength: 16000, required: false, suggestedValue: ai?.description || '', placeholder: 'Paste the job description, or skip for now' }] })
    questions.push({ id: id(group, 'purpose'), title: 'Is recruitment still open for this group?', context, when: answers => usingSetup(answers) && value(answers, 'purpose') === 'Mixed', fields: [{ id: 'answer', label: 'Group hiring purpose', kind: 'choice', suggestedValue: 'Historical', choices: [{ value: 'Historical', label: 'Past hires' }, { value: 'Active', label: 'Recruitment is still open' }] }] })
  }
  questions.push({ id: 'publish', title: 'Should we publish the active jobs when they are ready?', when: answers => usingSetup(answers) && options.groups.some(group => offerSetupMode(answers, group) === 'Active'), description: 'Jobs with missing required details stay available for review; imported profiles can still be saved.', fields: [{ id: 'answer', label: 'Publish active jobs', kind: 'choice', suggestedValue: 'No', choices: [{ value: 'No', label: 'Keep them unpublished for now', recommended: true }, { value: 'Yes', label: 'Publish if ready' }] }] })
  if (!questions.length) questions.push({ id: 'save-only', title: 'Save the reviewed profiles?', description: 'Hiring setup can be completed later by a user with the required access.', fields: [] })
  return questions
}
