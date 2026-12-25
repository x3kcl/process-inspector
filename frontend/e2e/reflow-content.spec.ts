// P-43b (#957): reflow of the content, the second half of P-43a (e2e/reflow-shell.spec.ts).
// At 720 CSS px the search rail sits above the results, the Operations bar spans the viewport,
// and no page of the route table scrolls sideways (a grid or a table scrolls inside its own
// box). Reflow only: no phone design and no WCAG 1.4.10 claim (owner decision D2 is open).
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { ROUTE_TABLE } from '../src/routing/routeTable'
import { scanA11y } from './a11y'
import { stubBff } from './smokeStub'

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await expect(page.getByRole('main')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('main').getByText('Loading…', { exact: true })).toHaveCount(0)
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 900 })
  await stubBff(page)
  // One finished job: the Operations bar only shows once there is a job to list.
  await page.route(
    (url) => url.pathname === '/api/bulk',
    async (route) => {
      await route.fulfill({
        json: [{ id: 'job-1', state: 'COMPLETED', verb: 'retry-job', items: [] }],
      })
    },
  )
})

test('at 720 px the search rail sits above the results and the Operations bar spans the viewport', async ({
  page,
}) => {
  await open(page, '/search')

  const rail = await page.locator('aside.pane-search').boundingBox()
  const results = await page.locator('.pane-results').boundingBox()
  const bar = await page.locator('.ops-drawer').boundingBox()
  expect(rail).not.toBeNull()
  expect(results).not.toBeNull()
  expect(bar).not.toBeNull()
  if (!rail || !results || !bar) return

  expect(rail.y + rail.height).toBeLessThanOrEqual(results.y)
  expect(results.width).toBeGreaterThanOrEqual(680)
  // Tall enough to show rows, not a sliver under the filter form.
  expect(results.height).toBeGreaterThanOrEqual(300)
  expect(bar.x).toBe(0)
  expect(bar.width).toBe(720)
  await scanA11y(page, 'search at 720 px')
})

test('at 720 px no page of the route table scrolls sideways', async ({ page }) => {
  test.setTimeout(120_000)
  const overflowing: string[] = []
  for (const entry of ROUTE_TABLE) {
    await open(page, entry.sample)
    const [scrollWidth, innerWidth] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ])
    if (scrollWidth > innerWidth) {
      overflowing.push(`${entry.sample}: ${String(scrollWidth)} > ${String(innerWidth)}`)
    }
  }
  expect(overflowing).toEqual([])
})
