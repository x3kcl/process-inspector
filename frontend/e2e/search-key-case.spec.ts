// #997: "business key contains" ignores case where the engine can. An engine that cannot is named
// on the result, so 0 instances for "ORDER" does not read as "no such case". The link of the header
// box opens the same search. Hermetic (mocked BFF), light and dark.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const ENGINES = [
  { id: 'engine-a', name: 'Orders 6.8', environment: 'dev', reachable: true },
  { id: 'engine-7', name: 'Orders 7.1', environment: 'dev', reachable: true },
]

async function mockBff(page: Page): Promise<unknown[]> {
  const searches: unknown[] = []
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/me') {
        await route.fulfill({ json: { role: 'VIEWER', engineRoles: { 'engine-a': 'VIEWER' } } })
      } else if (pathname === '/api/engines') {
        await route.fulfill({ json: ENGINES })
      } else if (pathname === '/api/search') {
        searches.push(route.request().postDataJSON())
        await route.fulfill({
          json: {
            rows: [],
            perEngine: {
              'engine-a': { ok: true, fetched: 0, total: 0, businessKeyCaseSensitive: true },
              'engine-7': { ok: true, fetched: 0, total: 0 },
            },
            statusCounts: {},
          },
        })
      } else {
        await route.fulfill({ json: [] })
      }
    },
  )
  return searches
}

for (const theme of ['light', 'dark'] as const) {
  test(`the search names the engine where upper and lower case count (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    const searches = await mockBff(page)
    await page.goto('/search?businessKeyLike=ORDER')

    await expect(page.getByText(/Upper and lower case count on engine-a:/)).toBeVisible()
    expect(searches[0]).toMatchObject({ businessKeyLike: 'ORDER' })
    await scanA11y(page, `search with an exact-case engine (${theme})`)

    await page.getByRole('button', { name: 'Filters ▸' }).click()
    await expect(page.getByLabel('Business key contains')).toHaveAttribute(
      'title',
      /Upper and lower case are the same/,
    )
  })
}
