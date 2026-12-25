// P-43a (#932): reflow of the shell. Below 900 px the main nav folds behind a "Menu" button, so
// the topbar never needs horizontal scrolling; from 900 px up it looks as before. Reflow only: no
// phone design and no WCAG 1.4.10 claim (owner decision D2 is open).
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'
import { stubBff } from './smokeStub'

const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' })

async function openJobs(page: Page, width: number, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript((t) => {
    localStorage.setItem('inspector.theme', t)
  }, theme)
  await stubBff(page)
  await page.goto('/jobs')
  await expect(page.getByRole('main')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

for (const theme of ['light', 'dark'] as const) {
  test(`at 720 px the nav links hide behind Menu and the topbar does not overflow (${theme})`, async ({
    page,
  }) => {
    await openJobs(page, 720, theme)
    const menu = mainNav(page).getByRole('button', { name: 'Menu' })
    const jobs = mainNav(page).getByRole('link', { name: 'Jobs', exact: true })

    await expect(menu).toBeVisible()
    await expect(menu).toHaveAttribute('aria-expanded', 'false')
    await expect(jobs).toBeHidden()
    const closed = await page
      .locator('header.topbar')
      .evaluate((el) => [el.scrollWidth, el.clientWidth])
    expect(closed[0]).toBeLessThanOrEqual(closed[1])
    await scanA11y(page, `menu closed at 720 px (${theme})`)

    await menu.click()

    await expect(menu).toHaveAttribute('aria-expanded', 'true')
    await expect(jobs).toBeVisible()
    // A greyed entry keeps its reason inside the opened menu (none for this ADMIN; the group does).
    await expect(mainNav(page).getByRole('group', { name: 'Admin' })).toBeVisible()
    const open = await page
      .locator('header.topbar')
      .evaluate((el) => [el.scrollWidth, el.clientWidth])
    expect(open[0]).toBeLessThanOrEqual(open[1])
    await scanA11y(page, `menu open at 720 px (${theme})`)

    await page.keyboard.press('Escape')
    await expect(jobs).toBeHidden()
    await expect(menu).toBeFocused()
  })
}

test('at 1280 px there is no Menu button and the nav links show', async ({ page }) => {
  await openJobs(page, 1280, 'light')

  await expect(mainNav(page).getByRole('button', { name: 'Menu' })).toBeHidden()
  await expect(mainNav(page).getByRole('link', { name: 'Jobs', exact: true })).toBeVisible()
  await scanA11y(page, 'nav at 1280 px')
})
