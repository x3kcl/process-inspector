// P-38 (#921): the ONE route table. e2e/route-smoke.spec.ts loads every `sample` in the light and
// the dark theme and runs the axe scan; scripts/check-e2e-a11y-coverage.mjs fails the build when a
// `path:` in src/main.tsx has no line here (or a line here has no route). Pure data, no imports.

export type SmokeTheme = 'light' | 'dark'

export interface RouteTableEntry {
  /** The route path exactly as written in src/main.tsx; '/' is the index route. */
  path: string
  /** A concrete URL of that route the smoke opens. */
  sample: string
  /**
   * A KNOWN axe violation of this page, per theme, with the issue that tracks it. The smoke then
   * expects the scan to FAIL in that theme (so the line must go when the page is fixed) and the
   * guard counts and prints every such line. Never add one to get a new page through.
   */
  knownViolation?: Partial<Record<SmokeTheme, string>>
}

export const ROUTE_TABLE: readonly RouteTableEntry[] = [
  { path: '/', sample: '/' },
  { path: 'search', sample: '/search' },
  { path: 'jobs', sample: '/jobs' },
  { path: 'tasks', sample: '/tasks' },
  { path: 'task-browser', sample: '/task-browser' },
  {
    path: 'incidents',
    sample: '/incidents',
    // The "home page" link in the intro has no theme colour: browser blue on dark, contrast 1.89.
    knownViolation: { dark: 'color-contrast: bare link in the intro (#927)' },
  },
  { path: 'incidents/:id', sample: '/incidents/7' },
  { path: 'inspect/:engineId/:instanceId', sample: '/inspect/eng1/inst-1' },
  {
    path: 'case/:engineId/:caseInstanceId',
    sample: '/case/eng1/case-1',
    // .case-back, .case-kind, .case-state, .case-diagram-no-layout-title and the diagram's .muted
    // have light-only colours in styles.css (contrast 1.06 to 2.08 on dark).
    knownViolation: { dark: 'color-contrast: case header and no-layout panel (#928)' },
  },
  { path: 'cases', sample: '/cases' },
  { path: 'audit', sample: '/audit' },
  { path: 'admin/housekeeping', sample: '/admin/housekeeping' },
  { path: 'admin/engines', sample: '/admin/engines' },
  { path: 'admin/engines/:id/system', sample: '/admin/engines/eng1/system' },
  { path: 'admin/access', sample: '/admin/access' },
  { path: 'admin/remediation-demand', sample: '/admin/remediation-demand' },
  { path: 'definitions', sample: '/definitions' },
  { path: 'definitions/:engineId/:key/versions', sample: '/definitions/eng1/orderFlow/versions' },
  {
    path: 'case-definitions/:engineId/:key/versions',
    sample: '/case-definitions/eng1/claimCase/versions',
  },
  { path: 'definitions/:engineId/:definitionId', sample: '/definitions/eng1/orderFlow:3:abc' },
  { path: 'deployments', sample: '/deployments' },
  {
    path: 'deployments/:engineId/:deploymentId',
    sample: '/deployments/eng1/dep-1',
    // The "Deployments" back link has no theme colour: browser blue on dark, contrast 1.89.
    knownViolation: { dark: 'color-contrast: bare back link (#927)' },
  },
]
