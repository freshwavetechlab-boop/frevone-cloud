import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const compile = file => ts.transpileModule(source(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const all = (node, predicate) => Array.isArray(node) ? node.flatMap(child => all(child, predicate)) : node?.props ? [...(predicate(node) ? [node] : []), ...all(node.props.children, predicate)] : []
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' ? node : node?.props ? text(node.props.children) : ''
function load(file) {
  const exports = {}
  new Function('exports', 'require', compile(file))(exports, name => {
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'react') return { createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value, useEffect() {}, useState: value => [value, () => {}] }
    if (name === './layout/AppPageHeader') return { PageHeaderPortal: 'PageHeaderPortal' }
    return new Proxy({}, { get: (_, key) => String(key) })
  })
  return exports
}

test('all headers use breadcrumbs without duplicate titles and preserve the Attendance navigation and client slots', () => {
  const Header = load('components/layout/AppPageHeader.tsx').default
  for (const workspace of ['attendance-review', 'employees', 'recruitment', undefined]) {
    const tree = Header({ workspace, title: 'Attendance Review', description: 'Review attendance', breadcrumbs: [{ title: 'Attendance Review' }], icon: null })
    assert.equal(all(tree, node => node.type === 'h1').length, 0)
    assert.equal(tree.props['aria-label'], 'Attendance Review')
    assert.equal(tree.props['aria-description'], 'Review attendance')
    assert.equal(all(tree, node => node.props.className === 'hrms-page-breadcrumb').length, 1)
    assert.equal(all(tree, node => node.props.id === 'attendance-review-navigation-controls').length, workspace === 'attendance-review' ? 1 : 0)
    if (workspace) assert.equal(all(tree, node => node.props.id === `${workspace}-client-controls`).length, 1)
    if (workspace) {
      assert.equal(all(tree, node => node.props.id === `${workspace}-view-controls`).length, 1)
      assert.equal(all(tree, node => node.props.id === `${workspace}-page-controls`).length, 1)
    }
  }
})

test('shell-managed client selection does not create a duplicate header client picker', () => {
  const Header = load('components/layout/AppPageHeader.tsx').default
  const tree = Header({ recruitment: true, externalClientScope: true, title: 'Overview', breadcrumbs: [{ title: 'Overview' }] })
  assert.equal(all(tree, node => node.props.id === 'recruitment-client-controls').length, 0)
  assert.equal(all(tree, node => node.props.id === 'recruitment-page-controls').length, 1)
})

test('pipeline actions share the breadcrumb row instead of creating a lower action row', () => {
  const Header = load('components/layout/AppPageHeader.tsx').default
  const tree = Header({ recruitment: true, externalClientScope: true, title: 'Pipeline', breadcrumbs: [{ title: 'Pipeline' }] })
  const context = all(tree, node => node.props.className === 'hrms-page-context-row')[0]
  assert.equal(all(context, node => node.props.id === 'recruitment-page-controls').length, 1)
  assert.equal(all(tree, node => node.props.className === 'recruitment-title-controls').length, 0)
})

test('workspace client controls use the top bar while assigned-client and assistant scopes stay separate', () => {
  const { resolveHeaderPortalTarget } = load('components/layout/AppPageHeader.tsx')
  const local = { id: 'recruitment-client-controls' }, assistant = { id: 'tool:recruitment-client-controls' }
  let external = false
  const shell = { getAttribute: () => external ? 'true' : 'false' }
  const find = id => ({ 'workspace-client-controls': shell, 'recruitment-client-controls': local, 'tool:recruitment-client-controls': assistant })[id] ?? null
  assert.equal(resolveHeaderPortalTarget('recruitment-client-controls', '', find), shell)
  assert.equal(resolveHeaderPortalTarget('recruitment-client-controls', 'tool', find), assistant)
  external = true
  assert.equal(resolveHeaderPortalTarget('recruitment-client-controls', '', find), null)
  assert.equal(resolveHeaderPortalTarget('recruitment-client-controls', 'tool', find), assistant)
  assert.equal(resolveHeaderPortalTarget('recruitment-client-controls', '', id => id === 'recruitment-client-controls' ? local : null), local)
})

test('view menus stay in their page and assistant controls remain isolated', () => {
  const { resolveHeaderPortalTarget } = load('components/layout/AppPageHeader.tsx')
  const shell = {}, local = {}, assistant = {}
  const find = id => ({ 'workspace-view-controls': shell, 'recruitment-view-controls': local, 'tool:recruitment-view-controls': assistant })[id] ?? null
  assert.equal(resolveHeaderPortalTarget('recruitment-view-controls', '', find), local)
  assert.equal(resolveHeaderPortalTarget('recruitment-view-controls', 'tool', find), assistant)
  assert.equal(resolveHeaderPortalTarget('recruitment-view-controls', '', id => id === 'recruitment-view-controls' ? local : null), local)
})

test('navigation portals both actions together and keeps the unsaved confirmation outside the header slot', () => {
  const Nav = load('components/AttendancePayrollNavigation.tsx').default
  const props = { onNavigate() {}, month: '2026-10', workLocationId: 10, employeeIds: [1], hasUnsavedChanges: true, busy: true, canContinue: true }
  const tree = Nav({ ...props, headerSlot: 'attendance-review-navigation-controls' })
  const portal = all(tree, node => node.type === 'PageHeaderPortal')[0]
  assert.equal(portal.props.slot, 'attendance-review-navigation-controls')
  assert.equal(all(portal, node => node.props.className === 'attendance-payroll-navigation').length, 1)
  assert.equal(all(portal, node => node.props['data-testid']?.startsWith('attendance-')).length, 2)
  assert.ok(all(portal, node => node.props['data-testid']?.startsWith('attendance-')).every(node => node.props.disabled))
  assert.equal(all(portal, node => node.props.title === 'Leave unsaved attendance edits?').length, 0)
  assert.equal(all(tree, node => node.props.title === 'Leave unsaved attendance edits?').length, 1)
  assert.equal(all(Nav(props), node => node.type === 'PageHeaderPortal').length, 0, 'embedded calendars retain inline navigation')
})

test('all three existing views keep the filters and view picker together while navigation targets the title row', () => {
  for (const file of ['ManualAttendanceManager', 'MonthlyAttendanceInputs', 'ManualLocationAttendanceGrid']) {
    const ast = ts.createSourceFile(`${file}.tsx`, source(`components/${file}.tsx`), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const nodes = []
    const visit = node => { nodes.push(node); ts.forEachChild(node, visit) }; visit(ast)
    const controls = nodes.filter(ts.isJsxElement).find(node => node.openingElement.attributes.properties.some(prop => ts.isJsxAttribute(prop) && prop.name.text === 'className' && prop.initializer?.text === 'attendance-review-controls'))
    assert.ok(controls, `${file} groups its controls`)
    assert.match(controls.getText(ast), /viewControls/)
    assert.match(controls.getText(ast), /attendance-review-refresh/)
    assert.doesNotMatch(controls.getText(ast), /<AttendancePayrollNavigation/)
    const nav = nodes.filter(ts.isJsxSelfClosingElement).find(node => node.tagName.getText(ast) === 'AttendancePayrollNavigation')
    assert.match(nav.getText(ast), /headerSlot=.*attendance-review-navigation-controls/)
  }
})
