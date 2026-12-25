// P-38 (#921): the route smoke. Every entry of the ONE route table (src/routing/routeTable.ts)
// is opened in the light and the dark theme against a stubbed BFF and must (1) render inside
// the shell, (2) not be the Not Found page, (3) not fall into an error boundary, and (4) pass
// the axe scan. Robust by design: no assertion on a page's own text, headings or markup, so a
// page can change freely; a NEW route is picked up from the table, and
// scripts/check-e2e-a11y-coverage.mjs fails the build when src/main.tsx has a route the table
// does not. Hermetic: /api/me is an ADMIN with both fleet grants, every other call answers []
// unless e2e/route-smoke-stubs.json has a body for its pathname.
import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { ROUTE_TABLE } from '../src/routing/routeTable'
import { scanA11y } from './a11y'

const ADMIN = {
  username: 'ada',
  role: 'ADMIN',
  engineRoles: { eng1: 'ADMIN' },
  registryAdmin: true,
  accessAdmin: true,
  breakGlass: false,
}

/** Pathname pattern (a regular expression, matched against the whole pathname) → JSON body. */
const STUBS_FILE = new URL('./route-smoke-stubs.json', import.meta.url)
const STUBS: [RegExp, unknown][] = existsSync(STUBS_FILE)
  ? Object.entries(JSON.parse(readFileSync(STUBS_FILE, 'utf8')) as Record<string, unknown>).map(
      ([pattern, body]) => [new RegExp(`^(?:${pattern})$`), body],
    )
  : []

function stubBody(pathname: string): unknown {
  const stub = STUBS.find(([pattern]) => pattern.test(pathname))
  if (stub) return stub[1]
  if (pathname === '/api/me') return ADMIN
  if (pathname === '/api/meta') return { ticketUrlTemplate: null }
  return []
}

async function stubBff(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      await route.fulfill({ json: stubBody(new URL(route.request().url()).pathname) })
    },
  )
}

test('the route table covers the application', () => {
  expect(ROUTE_TABLE.length).toBeGreaterThanOrEqual(20)
})

for (const entry of ROUTE_TABLE) {
  for (const theme of ['light', 'dark'] as const) {
    test(`${entry.path} opens at ${entry.sample} and is axe-clean (${theme})`, async ({ page }) => {
      await page.addInitScript((t) => {
        localStorage.setItem('inspector.theme', t)
      }, theme)
      await stubBff(page)

      await page.goto(entry.sample)

      // Settled: the lazy chunk is in and the page's stubbed requests are answered.
      await expect(page.getByRole('main')).toBeVisible()
      await page.waitForLoadState('networkidle')
      await expect(page.getByRole('main').getByText('Loading…', { exact: true })).toHaveCount(0)

      await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0)
      await expect(page.getByText('Unexpected Application Error')).toHaveCount(0)
      // The route boundary (ChunkErrorBoundary) and a page's own failure panel share this class.
      await expect(page.locator('.error-banner')).toHaveCount(0)

      const label = `${entry.sample} (${theme})`
      const known = entry.knownViolation?.[theme]
      if (known === undefined) {
        await scanA11y(page, label)
      } else {
        // A tracked gap (see the table line): the scan must still FAIL, so the line cannot
        // outlive the fix.
        await expect(
          scanA11y(page, label),
          `${label} is axe-clean now: remove its knownViolation "${known}" from routeTable.ts`,
        ).rejects.toThrow(/axe violations at "[^"]*":\ncolor-contrast \(\w+\): [^\n]*\n\n/)
      }
    })
  }
}
