// #861: signed out on a deployment with public demo users, the sign-in form names them and says
// where the password is. Axe-clean in both themes. Hermetic (mocked BFF).
import { expect, test } from '@playwright/test'
import { scanA11y } from './a11y'

for (const theme of ['light', 'dark'] as const) {
  test(`the sign-in form names the demo accounts (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      async (route) => {
        if (new URL(route.request().url()).pathname === '/api/signin-hint') {
          await route.fulfill({ json: { users: ['viewer', 'responder'] } })
        } else {
          await route.fulfill({ status: 401, json: { status: 401 } })
        }
      },
    )

    await page.goto('/')

    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(page.getByText('Demo accounts: viewer, responder.')).toBeVisible()
    await expect(page.getByRole('link', { name: 'README' })).toBeVisible()
    await scanA11y(page, `sign-in form with the demo hint (${theme})`)
  })
}
