// #928: the case instance page in both themes. The header (the back link, the "CMMN case" kind
// chip, the state chip in each of its three colours) and the no-layout diagram panel must pass
// the axe scan, and a `.muted` paragraph has the theme's muted text colour instead of the
// inherited ink. Hermetic: the bodies of e2e/route-smoke-stubs.json, with the case state varied.
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const STUBS = JSON.parse(
  readFileSync(new URL('./route-smoke-stubs.json', import.meta.url), 'utf8'),
) as Record<string, unknown>

const ADMIN = {
  username: 'ada',
  role: 'ADMIN',
  engineRoles: { eng1: 'ADMIN' },
  registryAdmin: true,
  accessAdmin: true,
  breakGlass: false,
}

const CASE = '/api/cases/eng1/case-1'

async function openCase(page: Page, theme: string, state: string): Promise<void> {
  await page.addInitScript((t) => {
    localStorage.setItem('inspector.theme', t)
  }, theme)
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname === '/api/me') return route.fulfill({ json: ADMIN })
      if (pathname === CASE) {
        const vitals = STUBS[CASE] as Record<string, unknown>
        return route.fulfill({ json: { ...vitals, state, ended: state !== 'ACTIVE' } })
      }
      return route.fulfill({ json: STUBS[pathname] ?? [] })
    },
  )
  await page.goto('/case/eng1/case-1')
}

/** What `color: var(<token>)` resolves to on this page, in the browser's own notation. */
async function tokenColour(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${name})`
    document.body.append(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  }, token)
}

for (const theme of ['light', 'dark']) {
  for (const state of ['ACTIVE', 'COMPLETED', 'TERMINATED']) {
    test(`the ${state} case page with the no-layout panel is axe-clean (${theme})`, async ({
      page,
    }) => {
      await openCase(page, theme, state)

      const main = page.getByRole('main')
      await expect(main.getByText('CMMN case', { exact: true })).toBeVisible()
      await expect(main.getByText(state, { exact: true })).toBeVisible()
      await expect(main.getByText('No case diagram', { exact: true })).toBeVisible()
      await expect(main.getByText('Loading…', { exact: true })).toHaveCount(0)

      await scanA11y(page, `${state} case (${theme})`)
    })
  }

  test(`a .muted paragraph has the theme's muted text colour (${theme})`, async ({ page }) => {
    await openCase(page, theme, 'ACTIVE')

    const note = page.getByRole('note').filter({ hasText: 'No case diagram' }).locator('.muted')
    await expect(note).toBeVisible()

    await expect(note).toHaveCSS('color', await tokenColour(page, '--color-text-muted'))
  })
}
