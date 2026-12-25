// P-41b (#934): the "Your access" panel stays inside the viewport. When the topbar wraps, the
// identity strip can land at the left of a row; a panel anchored to the button's right edge then
// opens half outside the window, where it cannot be scrolled to.
import { expect, test } from '@playwright/test'
import { scanA11y } from './a11y'
import { stubBff } from './smokeStub'

for (const theme of ['light', 'dark'] as const) {
  for (const px of ['720', '1000', '1280']) {
    test(`at ${px} px the Your access panel opens inside the viewport (${theme})`, async ({
      page,
    }) => {
      const width = Number(px)
      await page.setViewportSize({ width, height: 900 })
      await page.addInitScript((t) => {
        localStorage.setItem('inspector.theme', t)
      }, theme)
      await stubBff(page)
      await page.goto('/jobs')
      await expect(page.getByRole('main')).toBeVisible()
      await page.waitForLoadState('networkidle')

      await page.getByRole('button', { name: /^Your access/ }).click()

      const panel = page.getByRole('region', { name: 'Your access' })
      await expect(panel).toBeVisible()
      await expect(panel).toContainText('Highest role: ADMIN')
      const box = await panel.boundingBox()
      expect(box).not.toBeNull()
      expect(box?.x).toBeGreaterThanOrEqual(0)
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width)
      await scanA11y(page, `Your access open at ${px} px (${theme})`)
    })
  }
}
