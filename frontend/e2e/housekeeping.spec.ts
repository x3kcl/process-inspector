// #993, #994: the history delete from the filter to the result line. Hermetic (every /api call is
// fulfilled below), scanned in light and dark.
import { expect, test } from '@playwright/test'
import { scanA11y } from './a11y'

const PREVIEW = {
  count: 2,
  capped: false,
  prodInScope: true,
  prodMatched: false,
  sampleIds: ['c-1', 'c-2'],
  perEngine: [
    { engineId: 'dev', engineName: 'Orders DEV', environment: 'dev', count: 2 },
    { engineId: 'prod', engineName: 'Orders PROD', environment: 'prod', count: 0 },
  ],
  sample: [
    { engineId: 'dev', instanceId: 'c-1', businessKey: 'old-1' },
    { engineId: 'dev', instanceId: 'c-2', businessKey: 'old-2' },
  ],
}
const JOB = {
  id: 'job-7',
  verb: 'delete-case-history',
  state: 'COMPLETED',
  submittedBy: 'ada',
  submittedAt: '2026-12-26T10:00:00Z',
  totalItems: 2,
}

for (const theme of ['light', 'dark'] as const) {
  for (const failed of [0, 1]) {
    test(`delete finished cases by key start, ${String(failed)} failed (${theme})`, async ({
      page,
    }) => {
      const submits: unknown[] = []
      const job = { ...JOB, tallies: { ok: 2 - failed, failed }, items: [] }
      await page.addInitScript((t) => {
        localStorage.setItem('inspector.theme', t)
      }, theme)
      await page.route(
        (url) => url.pathname.startsWith('/api/'),
        async (route) => {
          const { pathname } = new URL(route.request().url())
          if (pathname === '/api/me')
            await route.fulfill({
              json: {
                username: 'ada',
                role: 'ADMIN',
                engineRoles: { dev: 'ADMIN', prod: 'ADMIN' },
              },
            })
          else if (pathname === '/api/bulk/history/preview') await route.fulfill({ json: PREVIEW })
          else if (pathname === '/api/bulk/history') {
            submits.push(route.request().postDataJSON())
            await route.fulfill({ json: job })
          } else if (pathname === '/api/bulk/job-7') await route.fulfill({ json: job })
          else if (pathname === '/api/meta') await route.fulfill({ json: {} })
          else await route.fulfill({ json: [] })
        },
      )

      await page.goto('/admin/housekeeping')
      await page.getByLabel('Scope').selectOption('cmmn')
      await page.getByLabel('Definition key').fill('order')
      await page.getByRole('textbox', { name: 'Business key', exact: true }).fill('old-')
      await page.getByLabel('Key match').selectOption('prefix')
      await page.getByRole('button', { name: 'Preview' }).click()

      await expect(page.getByRole('table', { name: 'First 2 of 2 matches' })).toBeVisible()
      await expect(page.getByText('Orders PROD (prod): 0')).toBeVisible()
      await scanA11y(page, `housekeeping preview (${theme})`)

      await page.getByRole('button', { name: /^Delete history/ }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toContainText('is deleted on Orders DEV (2)')
      await expect(dialog).not.toContainText('PRODUCTION')
      await scanA11y(page, `housekeeping dialog (${theme})`)
      await dialog.getByLabel(/Reason/).fill('retention run OPS-42')
      await dialog.getByLabel(/Type 2/).fill('2')
      await dialog.getByRole('button', { name: /^Delete 2 / }).click()

      await expect(
        page.getByText(`Finished: ${String(2 - failed)} deleted, ${String(failed)} failed.`),
      ).toBeVisible()
      expect(submits).toHaveLength(1)
      expect(submits[0]).toMatchObject({
        businessKey: 'old-',
        businessKeyPrefix: true,
        confirmedCount: 2,
      })
      // The toast fades on its own and is scanned elsewhere.
      await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 })
      await scanA11y(page, `housekeeping result (${theme})`)
      await page.screenshot({
        path: `test-results/hk-${theme}-${String(failed)}.png`,
        fullPage: true,
      })
    })
  }
}
