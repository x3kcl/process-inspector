// P-44b (#955): WCAG 2.2 SC 2.5.8, target size (minimum). Every button, select and text input
// on the three sampled pages is at least 24 CSS px tall. Not measured: inline text links (the
// criterion exempts them) and checkboxes and radio buttons (their size is the browser's own).
import { expect, test } from '@playwright/test'
import { scanA11y } from './a11y'
import { stubBff } from './smokeStub'

test('buttons, selects and inputs on /audit, /search and /jobs are at least 24 px tall', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stubBff(page)
  const tooSmall: string[] = []

  for (const path of ['/audit', '/search', '/jobs']) {
    await page.goto(path)
    await expect(page.getByRole('main')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('main').getByText('Loading…', { exact: true })).toHaveCount(0)

    tooSmall.push(
      ...(await page.evaluate((where) => {
        const controls = document.querySelectorAll<HTMLElement>(
          'button, select, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"])',
        )
        return [...controls]
          .filter((el) => el.checkVisibility({ visibilityProperty: true }))
          .map((el) => ({ el, height: el.getBoundingClientRect().height }))
          .filter(({ height }) => height > 0 && height < 24)
          .map(({ el, height }) => {
            const name =
              el.textContent.trim() ||
              el.getAttribute('aria-label') ||
              el.getAttribute('placeholder') ||
              el.className
            return `${where}: ${el.tagName.toLowerCase()} "${name}" is ${String(Math.round(height * 10) / 10)} px tall`
          })
      }, path)),
    )
    if (path === '/audit') await scanA11y(page, 'audit page')
  }

  expect(tooSmall).toEqual([])
})
