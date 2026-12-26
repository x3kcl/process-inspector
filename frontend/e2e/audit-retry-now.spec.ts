// #1000: on the real grid, the Outcome of a retry says beside "re-queued" what the engine says
// now. Hermetic; the page is scanned in the light and the dark theme.
import { expect, test } from '@playwright/test'
import { scanA11y } from './a11y'

const retry = (n: number, instanceId: string) => ({
  id: `00000000-0000-0000-0000-00000000000${String(n)}`,
  ts: `2026-12-26T02:3${String(n)}:00Z`,
  actor: 'operator',
  action: 'retry-job',
  engineId: 'eng1',
  instanceId,
  target: { label: `eng1:${instanceId}`, engineId: 'eng1', instanceId },
  outcome: 'ok',
  httpStatus: 200,
})

for (const theme of ['light', 'dark']) {
  test(`the Ops log says what became of a retry (${theme})`, async ({ page }) => {
    await page.addInitScript((value) => {
      localStorage.setItem('inspector.theme', value)
    }, theme)
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      async (route) => {
        const { pathname } = new URL(route.request().url())
        if (pathname === '/api/me') {
          await route.fulfill({ json: { role: 'OPERATOR', engineRoles: { eng1: 'OPERATOR' } } })
        } else if (pathname === '/api/audit') {
          await route.fulfill({ json: [retry(1, 'p-1'), retry(2, 'p-2'), retry(3, 'p-3')] })
        } else if (pathname === '/api/instances/eng1/p-1/jobs') {
          await route.fulfill({ json: { deadLetter: [{ id: 'job-1' }] } })
        } else if (pathname === '/api/instances/eng1/p-2/jobs') {
          await route.fulfill({ json: { deadLetter: [] } })
        } else if (pathname === '/api/instances/eng1/p-3/jobs') {
          await route.fulfill({ status: 404, json: { detail: 'gone' } })
        } else {
          await route.fulfill({ json: [] })
        }
      },
    )
    await page.goto('/audit')
    const outcome = (instance: string) =>
      page.getByRole('row').filter({ hasText: `eng1:${instance}` })
    await expect(outcome('p-1')).toContainText('re-queued · failed again')
    await expect(outcome('p-2')).toContainText('re-queued · no dead-letter job now')
    await expect(outcome('p-3')).toContainText('re-queued · could not check')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await scanA11y(page, `Ops log with followed-up retries (${theme})`)
  })
}
