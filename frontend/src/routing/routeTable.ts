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

// RED stub (#921): the GREEN commit fills this from src/main.tsx.
export const ROUTE_TABLE: readonly RouteTableEntry[] = []
