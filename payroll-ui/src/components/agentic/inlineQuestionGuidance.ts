import { inlineInitialValue, inlineQuestionProblem, type InlineQuestion } from './inlineWorkflow'

export type InlineQuestionGuidanceContext = {
  clientName?: string
  task?: string
  answers?: Array<{ question: InlineQuestion; value: unknown }>
}
export type InlineQuestionGuidance = {
  hint: string
  examples: string[]
  suggestions: Array<{ label: string; value: string | number | Array<string | number> }>
}

const clean = (value: string) => value.trim().replace(/\s+/g, ' ')
const code = (value: string) => clean(value).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
const factualText = /(?:e-?mail|phone|mobile|meeting.*(?:link|url)|(?:link|url).*meeting|address|aadhaar|aadhar|\bpan\b|ifsc|bank|account|document number|employee code|employee id|candidate code|application code|signature|signer|full name|first name|last name|candidate.?s? name|employee.?s? name|name.*(?:candidate|employee)|evidence|proof|feedback|\bnotes?\b|\bcomments?\b|verified experience|actual experience|reason|justification|rejection)/i
const financialAmount = /(?:salary|ctc|budget|wages?|compensation|income|gross|net pay|amount)/i
const textFieldGuidance: Array<{ match: RegExp; hint: string; examples: string[] }> = [
  { match: /business unit/i, hint: 'Use the business unit stated in the client request or existing master.', examples: ['Format: [business unit name] — enter the actual unit.'] },
  { match: /cost cent(?:er|re)/i, hint: 'Use the cost-centre code or label from the client’s approved request.', examples: ['Format: [cost-centre code] or [cost-centre name].'] },
  { match: /department|division/i, hint: 'Use the actual department, division or team responsible for this requirement.', examples: ['Format: [department or division name].'] },
  { match: /employment type|hiring type/i, hint: 'Use the employment or hiring category approved for this role.', examples: ['Contractual / Permanent / Temporary — format examples; use the actual approved category.'] },
  { match: /work mode/i, hint: 'Use the approved work arrangement for this role.', examples: ['Office / Hybrid / Remote — format examples; use the approved arrangement.'] },
  { match: /work location|job location|office.*city/i, hint: 'Use the client’s actual work location, office or city.', examples: ['Format: [office or city], [state] — copy the actual location.'] },
  { match: /project/i, hint: 'Use the project or contract named in the client requirement.', examples: ['Format: [project or contract name].'] },
  { match: /experience range|minimum experience|years.*experience/i, hint: 'State the experience required by the role or verified in the source record.', examples: ['Format: [minimum]–[maximum] years, or the exact approved experience requirement.'] },
  { match: /source reference/i, hint: 'Copy the file number, computer number or email reference from the original request.', examples: ['Format: [file number] / [computer number] / [original email subject].'] },
  { match: /source type/i, hint: 'Identify the kind of source that supports this request.', examples: ['Email / Letter / Work order — examples; use the actual source type.'] },
  { match: /source document name|source document(?!.*date)/i, hint: 'Use the original source document’s file name.', examples: ['Format: [original-file-name].pdf — use the uploaded file’s actual name.'] },
  { match: /source authority|who sent.*work order/i, hint: 'Use the issuing or approving authority recorded in the original request.', examples: ['Format: [issuing department or approving authority].'] },
  { match: /external approval status|client approval state/i, hint: 'Use the approval state actually recorded by the client.', examples: ['Approved / Pending / Sent back — examples; use the current recorded state.'] },
  { match: /source notes|internal note/i, hint: 'Record the actual source context, unresolved ambiguity or internal instruction.', examples: ['Format: [source reference]; [actual ambiguity or missing detail].'] },
  { match: /external position code|client position code/i, hint: 'Copy the exact position code supplied by the client.', examples: ['Format: CLIENT_ROLE_001 — a format example, not a generated client code.'] },
  { match: /currency/i, hint: 'Use the currency code approved for the salary or budget.', examples: ['INR / USD — currency-code examples; use the approved currency.'] },
  { match: /(?:role|position|jd).*(?:title|name)|title.*(?:role|position|jd)/i, hint: 'Use the approved role title from the client request or reviewed JD.', examples: ['Format: [approved role title] — copy the real title.'] },
  { match: /business justification|reason for hiring|hiring notes/i, hint: 'Explain the actual business need and supporting client instruction.', examples: ['Format: [actual business need]; [supporting client instruction or reference].'] },
]

/** Pure display guidance. Every proposed value still requires an explicit answer and native validation. */
export function guidanceForInlineQuestion(question: InlineQuestion, context: InlineQuestionGuidanceContext = {}): InlineQuestionGuidance {
  const title = question.title, lower = title.toLowerCase(), client = clean(context.clientName || '')
  const result: InlineQuestionGuidance = { hint: '', examples: [], suggestions: [] }
  const limit = question.maxLength && question.maxLength > 0 ? question.maxLength : undefined
  const sample = (value: string) => (limit ? value.slice(0, limit) : value).trim()
  const suggest = (label: string, value: string | number | Array<string | number>) => {
    if (inlineQuestionProblem(question, value)) return
    if (result.suggestions.some(row => JSON.stringify(row.value) === JSON.stringify(value))) return
    result.suggestions.push({ label, value })
  }
  const prior = (pattern: RegExp) => {
    const entry = [...(context.answers || [])].reverse().find(row => pattern.test(row.question.title) && typeof row.value === 'string' && clean(row.value))
    return entry ? clean(entry.value as string) : ''
  }
  const existing = inlineInitialValue(question)
  if (question.kind !== 'file' && (typeof existing === 'string' && Boolean(existing.trim()) || typeof existing === 'number' || Array.isArray(existing) && existing.length > 0 && existing.every(value => typeof value === 'string' || typeof value === 'number'))) {
    suggest('Keep the current answer', existing as string | number | Array<string | number>)
  }

  if (question.kind === 'choice') {
    result.hint = 'Choose the option that matches this step. These are the actual options available in the current client and process.'
    result.examples = question.choices?.length ? question.choices.slice(0, 3).map(row => row.description ? `${row.label} — ${row.description}` : row.label) : ['Wait for an available configured option or review the preceding step.']
    // Do not rank a person, job or record arbitrarily; a valid prefilled selection can be kept.
    if (existing === undefined && question.choices?.length === 1) suggest(question.choices[0].label, question.choices[0].value)
  } else if (question.kind === 'multi') {
    result.hint = `Select only the entries that belong in this step. You can add or remove selections before sending.${question.required === false ? ' Leaving this optional selection empty is allowed.' : ''}`
    result.examples = question.choices?.length ? [`Available entries include ${question.choices.slice(0, 3).map(row => row.label).join(', ')}.`, 'Choose the intended entries; selecting everything is not automatic.'] : ['No configured entries are currently available. Review the preceding selection.']
  } else if (question.kind === 'number') {
    const percentage = /percent|percentage|\(%\)|weight|variance|threshold|score/i.test(title)
    const money = financialAmount.test(title) && !percentage
    const bounds = [question.min !== undefined ? `at least ${question.min}` : '', question.max !== undefined ? `at most ${question.max}` : ''].filter(Boolean).join(' and ')
    result.hint = `${money ? 'Enter the actual approved amount from the relevant employee, offer or budget record.' : 'Enter a number, or use a suitable preset and adjust it.'}${bounds ? ` Use ${bounds}.` : ''}${question.precision === 0 ? ' Use a whole number.' : question.precision !== undefined ? ` Use up to ${question.precision} decimal places.` : ''}`
    const presets = question.suggestions?.length ? question.suggestions : money ? []
      : /opening|number of|how many|count|position|stage/i.test(title) ? [1, 2, 3, 5, 10]
        : /days|sla/i.test(title) ? [0, 7, 15, 30, 45]
          : /hours|duration|minutes/i.test(title) ? [0, 1, 4, 8, 24, 48, 60]
            : percentage ? [0, 10, 20, 50, 100] : [question.min ?? 0, 1, 2]
    for (const value of presets) suggest(String(value), value)
    result.examples = result.suggestions.length ? result.suggestions.slice(0, 3).map(row => String(row.value))
      : [money ? 'Use the approved numeric amount; omit currency symbols and thousands separators.' : `Enter a valid number${bounds ? ` ${bounds}` : ''}.`]
  } else if (question.kind === 'month' || question.kind === 'time') {
    result.hint = question.kind === 'month' ? 'Choose the payroll month to use for attendance, simulation and payroll review. You can select a previous month.' : 'Choose a valid time using the time input. Keep the configured shift and local time zone in mind.'
    result.examples = [question.kind === 'month' ? 'YYYY-MM — select the intended payroll month.' : 'HH:mm — select a time such as 09:00.']
    if (typeof existing === 'string' && !inlineQuestionProblem(question, existing)) result.examples.unshift(existing)
  } else if (question.kind === 'formula') {
    result.hint = 'Use the approved client expression. Type a component code or function to see the existing formula editor suggestions; 0 remains zero.'
    result.examples = ['0 — enter an individual employee amount later.', 'ROUND(BASIC * 20%, 0) — only when Basic is included and that client rule applies.']
  } else if (question.kind === 'date' || question.kind === 'datetime') {
    result.hint = `${/joining|received|working|issue|expiry|interview|source document|hiring request/i.test(title) ? 'Use the actual date recorded for this event or document.' : 'Choose the date that should apply to this step.'} ${question.kind === 'datetime' ? 'Include the time and check the time zone selected for this step.' : 'Use year, month and day.'}${question.required === false ? ' You can leave this optional date blank.' : ''}`
    result.examples = [question.kind === 'datetime' ? 'YYYY-MM-DD HH:mm — select a date and time.' : 'YYYY-MM-DD — select the actual date.']
    if (typeof existing === 'string' && !inlineQuestionProblem(question, existing)) result.examples.unshift(existing)
  } else if (question.kind === 'file') {
    result.hint = `Choose the required source document.${question.accept ? ` Supported formats: ${question.accept}.` : ''}${question.maxBytes ? ` Maximum file size: ${(question.maxBytes / 1048576).toLocaleString('en-IN', { maximumFractionDigits: 2 })} MB.` : ''}`
    result.examples = [/resume|cv/i.test(title) ? 'Select the candidate’s actual Resume/CV file.' : /jd|hiring request/i.test(title) ? 'Select the client’s actual hiring request or JD document.' : /signature/i.test(title) ? 'Select your own permitted signature image.' : 'Select the actual document requested in this step.', question.multiple ? 'You may select multiple supported files.' : 'Select one supported file.']
  } else if (question.kind === 'review') {
    const custom = question.choices === undefined ? null : question.choices
    result.hint = custom ? custom.length ? 'Read the values shown below, including the selected client and linked records, then choose the appropriate action shown for this review.' : 'Read the values shown below. No review action is currently available; check the preceding step.' : 'Read the values shown below, including the selected client and linked records. Confirm only after checking them; choose Edit to correct an answer in this chat.'
    result.examples = custom ? custom.length ? custom.slice(0, 3).map(row => row.description ? `${row.label} — ${row.description}` : row.label) : ['Check the preceding step for the required review action.'] : ['Confirm — the reviewed values are correct.', 'Edit — change an answer before any save, send or approval action.']
    // Review actions are never proposed as a shortcut or carried in from another step.
    result.suggestions = []
  } else {
    const processName = prior(/hiring process name|(?:copied )?process.*called|name.*(?:hiring )?process/i)
    const messageContent = /message body|mail body|email body|mail.*subject|subject.*mail|email subject|what.*message.*send/i.test(title)
    const fieldGuidance = textFieldGuidance.find(row => row.match.test(title))
    if (fieldGuidance) {
      result.hint = fieldGuidance.hint
      result.examples = fieldGuidance.examples
    } else if (factualText.test(title) && !messageContent) {
      result.hint = 'Enter the verified value from the relevant person, event or source document. The examples show the format to use.'
      result.examples = /email/i.test(title) ? ['Format: name@example.com — enter the person’s real registered address.']
        : /mobile|phone/i.test(title) ? ['Use the verified phone number, including country code when required.']
          : /meeting.*(?:link|url)|(?:link|url).*meeting/i.test(title) ? ['Paste the real meeting link from the scheduling provider.']
            : /reason|justification|evidence|proof|feedback|comment|experience/i.test(title) ? ['Describe the actual reason or observed evidence in your own words.']
              : /signature|signer|name/i.test(title) ? ['Use the person’s actual saved name or your own signer name.']
                : ['Copy the exact value from the verified master record or source document.']
    } else if (/process/.test(lower) && /name|called/.test(lower) && !/code|reference/.test(lower)) {
      result.hint = 'Give this hiring process a recognizable name. You can use the client name and edit the wording before sending.'
      result.examples = [sample(`${client || 'Client'} hiring process`), sample(`${client || 'Client'} recruitment and joining`), sample(`${client || 'Client'} hiring approvals`)]
      result.examples.forEach(value => suggest(value, value))
    } else if (/code.*process|process.*code|short reference|stage reference/i.test(title)) {
      result.hint = 'Use a short, stable reference containing letters, numbers and underscores. The prefilled reference is suitable unless your team uses a different code.'
      const stageReference = /short reference|stage reference|stage.*code|code.*stage/i.test(title)
      const answers = context.answers || []
      const nameIndex = answers.findLastIndex(row => /what is this stage called|which name should this hiring stage use/i.test(row.question.title) && typeof row.value === 'string' && row.value !== '__custom__')
      const stageName = nameIndex >= 0 ? String(answers[nameIndex].value) : title.match(/identify\s+(.+?)\??$/i)?.[1] || ''
      const stageValue = [...answers.slice(nameIndex + 1)].reverse().find(row => row.question.kind === 'text' && /short reference|stage reference|stage.*code/i.test(row.question.title) && typeof row.value === 'string')?.value
      const name = stageReference ? typeof stageValue === 'string' ? stageValue : stageName : processName || `${client || 'Client'} hiring process`
      const value = sample(typeof existing === 'string' && existing.trim() ? existing : code(name) || (stageReference ? 'STAGE_REFERENCE' : 'HIRING_PROCESS'))
      result.examples = [value]
      if (!existing) suggest(value, value)
    } else if (/describe.*process|process.*description|description.*process/i.test(title)) {
      result.hint = 'Summarize what this process covers. Mention its main steps rather than technical configuration; edit the suggested sentence to match your actual process.'
      const scope = prior(/process cover hiring demand/i)
      const steps = scope === 'Position' ? 'work orders, hiring requests, profile review and hiring approvals' : scope === 'Application' ? 'candidate screening, interviews, offers and joining' : 'hiring requests, candidate screening, interviews, offers and joining'
      const name = processName || (client ? `${client} hiring process` : 'This hiring process')
      const summaries = [sample(`${name} covers ${steps}.`), sample(`${name} coordinates ${scope === 'Position' ? 'client staffing requirements, profile review and hiring decisions' : scope === 'Application' ? 'candidate applications through screening, interviews, offer decisions and joining' : 'client staffing requirements and candidate progress through offers and joining'}.`), sample(`${name} tracks the ${scope === 'Position' ? 'hiring demand' : scope === 'Application' ? 'candidate journey' : 'hiring journey'}, with reviews and approvals where configured.`)]
      result.examples = summaries
      summaries.forEach((value, index) => suggest(['Use process overview', 'Use coordination summary', 'Use progress summary'][index], value))
    } else if (/work.order.*(?:number|reference)|reference.*work.order/i.test(title)) {
      result.hint = 'Use the original client work-order reference. A format example is not a generated or verified work-order number.'
      result.examples = ['WO-YYYY-NNN — replace this format with the actual client reference.']
    } else if (/hiring instruction about|work.order.*subject/i.test(title)) {
      result.hint = 'Summarize the work order in a short subject. Use the actual client or role if it is already known.'
      const role = prior(/role or position title|role name for this line/i), value = sample(role ? `${role} hiring requirement` : `${client || 'Client'} staffing requirement`)
      result.examples = [value]
      suggest(value, value)
    } else if (/mail.*subject|subject.*mail|email subject/i.test(title)) {
      result.hint = 'Use a short subject describing the message. Edit this wording to match what you are actually sending.'
      const value = sample(`${client ? `${client}: ` : ''}Recruitment update`)
      result.examples = [value]
      suggest(value, value)
    } else if (/message body|mail body|email body|what.*message.*send/i.test(title)) {
      result.hint = 'Write the message you intend to send. Check the recipient and any attachments separately before the final send review.'
      const value = sample('Hello, please review the details below and let us know if you have any questions.')
      result.examples = [value]
      suggest('Start with this editable message', value)
    } else if (/role summary|jd title|role.*purpose|responsibilit|qualification|skill|certification|benefit/i.test(title)) {
      result.hint = 'Use the reviewed client request or JD as the source. Keep verified parser prefill when correct, or describe the actual requirement in your own words.'
      result.examples = [/title/i.test(title) ? 'Use the approved role title from the client request.' : 'Describe the actual requirement and any required level or conditions.']
    } else {
      result.hint = `Enter a clear answer relevant to “${title}”. Keep any correct prefilled value, or edit it before sending.${question.required === false ? ' This answer is optional.' : ''}`
      result.examples = [typeof existing === 'string' && existing.trim() ? existing : 'Use a short, specific answer from the actual client requirement.']
    }
  }
  if (question.guidance) {
    if (question.guidance.hint?.trim()) result.hint = question.guidance.hint.trim()
    if (question.guidance.examples?.some(value => value.trim())) result.examples = question.guidance.examples.map(value => value.trim()).filter(Boolean)
    if (question.guidance.suggestions) {
      result.suggestions = []
      const factual = question.kind === 'text' && factualText.test(title) && !/message body|mail body|email body|mail.*subject|subject.*mail|email subject/i.test(title)
      const money = question.kind === 'number' && financialAmount.test(title) && !/percent|weight|variance|threshold|score/i.test(title)
      for (const row of question.guidance.suggestions) {
        if (question.kind === 'review' || question.kind === 'file') continue
        if ((factual || money) && JSON.stringify(row.value) !== JSON.stringify(existing) && !(context.answers || []).some(answer => answer.question.title === question.title && JSON.stringify(answer.value) === JSON.stringify(row.value))) continue
        suggest(row.label, row.value)
      }
    }
  }
  if (question.kind === 'text') {
    result.examples = result.examples.map(sample).filter(Boolean)
    if (!result.examples.length) result.examples = [sample('Actual value') || 'Value']
    if (limit) result.hint += ` Maximum ${limit} characters.`
  }
  return result
}
