// P-17 (#856): an unknown URL renders "Page not found" INSIDE the shell — topbar and omnibox
// stay, there is a way back — instead of react-router's bare "Unexpected Application Error!
// 404 Not Found". Axe-clean in both themes. Hermetic (mocked BFF, signed-in VIEWER).
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const VIEWER = {
  username: 'vera',
  role: 'VIEWER',
  engineRoles: { eng1: 'VIEWER' },
  registryAdmin: false,
  accessAdmin: false,
  breakGlass: false,
}

async function mockViewerBff(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/me') {
        await route.fulfill({ json: VIEWER })
      } else if (pathname === '/api/meta') {
        await route.fulfill({ json: { ticketUrlTemplate: null } })
      } else {
        await route.fulfill({ json: [] })
      }
    },
  )
}

for (const theme of ['light', 'dark'] as const) {
  test(`an unknown URL shows Page not found inside the shell (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    await mockViewerBff(page)

    await page.goto('/nope-nothing')

    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
    await expect(page.getByText('Unexpected Application Error')).toHaveCount(0)
    // The shell is still there: the topbar home link and the omnibox.
    const topbar = page.locator('header.topbar')
    await expect(topbar.getByRole('link', { name: 'Flowable Process Inspector' })).toBeVisible()
    await expect(topbar.getByRole('search')).toBeVisible()
    await expect(topbar.getByRole('link', { name: 'Ops log' })).toBeVisible()
    await scanA11y(page, `not-found page (${theme})`)

    // The page's own way back works.
    await page.getByRole('main').getByRole('link', { name: /home/i }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0)
  })
}
