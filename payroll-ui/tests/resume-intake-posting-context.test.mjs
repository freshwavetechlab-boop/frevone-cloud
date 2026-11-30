import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentResumeIntake.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
const walk = (node, test) => Array.isArray(node) ? node.flatMap(child => walk(child, test)) : node?.props ? [...(test(node.props) ? [node.props] : []), ...['children', 'action', 'footer'].flatMap(key => walk(node.props[key], test))] : []
const posting = (extra = {}) => ({ id: 777, clientId: 55, positionId: 9, status: 'Published', publicTitle: 'Synthetic job', enableResumeParsing: true, applicationFormVersionId: null, ...extra })

function mount(rows, initialJobPostingId = 777) {
  const slots = [], calls = [], forms = []; let cursor = 0, effects = [], dirty = true, tree
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
  }
  const component = {}, clientRows = [{ id: 55, name: 'Synthetic client' }], positions = [{ id: 9, clientId: 55, requisitionId: 1, positionTitle: 'Synthetic officer', positionCode: 'POS9', status: 'Open' }]
  new Function('exports', 'require', source)(component, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === './ToastProvider') return { useToast: () => () => {} }
    if (name === './ClientOption') return { clientChoice: row => ({ value: row.id, label: row.name }), clientSelectProps: () => ({}) }
    if (name === '../services/payrollService') return { getClients: async () => clientRows }
    if (name === '../services/recruitmentService') return { getRecruitmentOpenPositions: async () => positions }
    if (name === '../services/recruitmentOrchestrationService') return {
      getRecruitmentJobPostings: async () => rows, getRecruitmentJobDescriptions: async () => [],
      getRecruitmentForms: async clientId => { forms.push(clientId); return [] },
      getRecruitmentForm: async () => null,
    }
    if (name === '../services/recruitmentCandidateRequirements') return { candidateDraftRequirements: () => ({ fields: new Map(), additional: [] }), missingCandidateDraftFields: () => [] }
    if (name === '../utils/resumeDraftReview') return { retainResumeDrafts: () => [] }
    if (name === '../services/recruitmentTalentService') return {
      previewRecruitmentResume: async payload => { calls.push({ name: 'preview', payload }); return { ok: true, data: { fileName: 'synthetic.txt', firstName: 'Synthetic', lastName: 'Person', skills: [], certifications: [], parsingStatus: 'Parsed' } } },
      intakeRecruitmentResumes: async payload => { calls.push({ name: 'upload', payload }); return { ok: true, data: { totalFiles: 1, imported: 1, needsReview: 0, items: [] } } },
    }
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    return { __esModule: true, default: name }
  })
  const render = () => { let count = 0; do { dirty = false; cursor = 0; effects = []; tree = component.default({ open: true, onClose: () => {}, initialClientId: 55, initialPositionId: 9, initialJobPostingId, contextClients: clientRows, contextPositions: positions }); effects.forEach(fn => fn()); if (++count > 35) throw Error('Intake fixture failed to settle') } while (dirty) }
  const flush = async () => { for (let i = 0; i < 20; i++) { await Promise.resolve(); render() } }
  const one = predicate => walk(tree, predicate)[0]
  render()
  return { calls, forms, flush, one,
    async previewAndUpload() {
      await flush()
      one(props => props['data-testid'] === 'resume-intake-files').children.props.onChange({ fileList: [{ originFileObj: { name: 'synthetic.txt', lastModified: 1, size: 100 } }] })
      await flush()
      const preview = one(props => props['data-testid'] === 'resume-intake-preview'); assert.equal(preview.disabled, false); preview.onClick(); await flush()
      const upload = one(props => props['data-testid'] === 'resume-intake-submit'); assert.ok(upload); assert.equal(upload.disabled, false); upload.onClick(); await flush()
    },
  }
}

for (const scenario of [
  { name: 'deleted posting with no fallback', rows: [], expected: null },
  { name: 'closed posting with ambiguous published replacements', rows: [posting({ status: 'Closed', enableResumeParsing: false, applicationFormVersionId: 999 }), posting({ id: 888 }), posting({ id: 889 })], expected: null },
  { name: 'cancelled posting with unique published replacement', rows: [posting({ status: 'Cancelled', enableResumeParsing: false, applicationFormVersionId: 999 }), posting({ id: 888 })], expected: 888 },
  { name: 'posting belonging to another client', rows: [posting({ clientId: 70, enableResumeParsing: false, applicationFormVersionId: 999 })], expected: null },
  { name: 'posting belonging to another position', rows: [posting({ positionId: 19, enableResumeParsing: false, applicationFormVersionId: 999 })], expected: null },
  { name: 'valid selected posting', rows: [posting()], expected: 777 },
]) test(`resume intake clears or resolves ${scenario.name} before parser and final-upload payload`, async () => {
  const view = mount(scenario.rows); await view.previewAndUpload()
  assert.deepEqual(view.calls.map(call => [call.name, call.payload.jobPostingId]), [['preview', scenario.expected], ['upload', scenario.expected]])
  assert.equal(view.calls[0].payload.enableParsing, true)
  assert.equal(view.calls[1].payload.forceUpload, false)
  assert.deepEqual(view.forms, [], 'stale forms never load')
})
