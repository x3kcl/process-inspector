// #927: a link without a class takes the theme's link colour (--color-link) in both themes,
// instead of the browser default blue (contrast 1.89 on the dark page background). Proven on
// the two pages the route smoke found: the "home page" link in the Incidents intro and the
// "Deployments" back link of the deployment detail page. Hermetic: /api/me is an admin, every
// other call answers [].
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const ADMIN = {
  username: 'ada',
  role: 'ADMIN',
  engineRoles: { eng1: 'ADMIN' },
  registryAdmin: true,
  accessAdmin: true,
  breakGlass: false,
}

async function open(page: Page, theme: string, url: string): Promise<void> {
  await page.addInitScript((t) => {
    localStorage.setItem('inspector.theme', t)
  }, theme)
  await page.route(
    (u) => u.pathname.startsWith('/api/'),
    async (route) => {
      const pathname = new URL(route.request().url()).pathname
      await route.fulfill({ json: pathname === '/api/me' ? ADMIN : [] })
    },
  )
  await page.goto(url)
}

/** What `color: var(--color-link)` resolves to on this page, in the browser's own notation. */
async function themeLinkColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--color-link)'
    document.body.append(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  })
}

const BARE_LINKS = [
  { url: '/incidents', name: 'home page' },
  { url: '/deployments/eng1/dep-1', name: 'Deployments' },
]

for (const { url, name } of BARE_LINKS) {
  for (const theme of ['light', 'dark']) {
    test(`the "${name}" link at ${url} has the theme link colour (${theme})`, async ({ page }) => {
      await open(page, theme, url)

      const link = page.getByRole('main').getByRole('link', { name, exact: true })
      await expect(link).toBeVisible()

      await expect(link).toHaveCSS('color', await themeLinkColour(page))
      await scanA11y(page, `${url} (${theme})`)
    })
  }
}
