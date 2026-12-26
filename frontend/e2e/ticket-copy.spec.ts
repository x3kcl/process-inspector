// TS-DET-11 / #999: "copy for ticket" puts the latest note and the last actions into the text and
// shows what was copied. Hermetic (mocked BFF), light and dark.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const ENGINE = { id: 'eng1', name: 'Payments DEV', environment: 'dev', reachable: true }
const VITALS = {
  engineId: 'eng1',
  processInstanceId: 'inst-1',
  compositeId: 'eng1:inst-1',
  businessKey: 'order-4711',
  status: 'ACTIVE',
  definitionName: 'Order flow',
  definitionVersion: 3,
  startTime: '2026-07-01T08:00:00Z',
}
// Longer than the preview box, so its scroll area is part of the axe scan.
const NOTE = 'do NOT retry, it double-books; the tax service fix comes at 9. '.repeat(6)

async function mockBff(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      const instance = '/api/instances/eng1/inst-1'
      const json =
        pathname === '/api/me'
          ? { role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } }
          : pathname === '/api/engines'
            ? [ENGINE]
            : pathname === instance
              ? VITALS
              : pathname === `${instance}/variables`
                ? { processVariables: [], executionScopes: [], source: 'runtime' }
                : pathname === `${instance}/notes`
                  ? [{ id: 1, author: 'rita', body: NOTE, ts: '2026-07-06T14:09:00Z' }]
                  : pathname === `${instance}/audit`
                    ? [
                        {
                          id: 'a1',
                          action: 'retry-job',
                          actor: 'omar',
                          outcome: 'ok',
                          ts: '2026-07-06T15:05:00Z',
                        },
                      ]
                    : []
      await route.fulfill({ json })
    },
  )
}

for (const theme of ['light', 'dark'] as const) {
  test(`copy for ticket shows the copied text with note and actions (${theme})`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    await mockBff(page)
    await page.goto('/inspect/eng1/inst-1')
    await page.getByRole('button', { name: 'copy for ticket' }).click()

    const preview = page.getByRole('region', { name: 'Ticket text' })
    await expect(preview).toContainText('Copied to the clipboard')
    await expect(preview).toContainText('Latest note: do NOT retry, it double-books')
    await expect(preview).toContainText(
      'Actions taken: retry-job: re-queued (omar, 2026-07-06T15:05:00Z)',
    )
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      await preview.locator('pre').textContent(),
    )
    await scanA11y(page, `ticket preview (${theme})`)

    await preview.getByRole('button', { name: 'Close' }).click()
    await expect(preview).toHaveCount(0)
    await expect(page.getByRole('button', { name: /copy for ticket|Copied/ })).toBeFocused()
  })
}
