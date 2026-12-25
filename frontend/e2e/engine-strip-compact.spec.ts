// P-42a (#953): the engine strip is one line on every route except home. The alarm lane stays
// in it; the other lanes, the version, the throughput and the health link are on home only.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'
import { ADMIN } from './smokeStub'

const ENGINE = {
  id: 'eng1',
  name: 'Engine eng1',
  environment: 'dev',
  mode: 'FULL',
  reachable: true,
  engineVersion: '7.1.0',
  jobLanes: { executable: 1, timer: 0, suspended: 0, deadletter: 4, history: 0 },
  throughput: {
    starts10m: { current: 12, reference: 10 },
    finishes10m: { current: 9, reference: 10 },
  },
}

async function open(page: Page, path: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const pathname = new URL(route.request().url()).pathname
      const body = pathname === '/api/me' ? ADMIN : pathname === '/api/engines' ? [ENGINE] : []
      await route.fulfill({ json: body })
    },
  )
  await page.goto(path)
  await expect(page.getByRole('main')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

test('on a list page the strip is one line and keeps the alarm lane', async ({ page }) => {
  await open(page, '/search')
  const strip = page.getByRole('group', { name: 'Engine health' })

  // By class, not by label: the lane wording is not this spec's subject.
  await expect(strip.locator('a.lane-alarm')).toContainText('4')
  await expect(strip.locator('a.lane-alarm')).toBeVisible()
  await expect(strip.locator('.lane:not(.lane-alarm)')).toHaveCount(4)
  await expect(strip.locator('.lane:not(.lane-alarm)').first()).toBeHidden()
  await expect(strip.getByRole('combobox', { name: 'Throughput window' })).toBeHidden()
  const box = await strip.boundingBox()
  expect(box?.height).toBeLessThanOrEqual(40)
  await scanA11y(page, 'compact strip on /search')
})

test('home keeps the full engine cards', async ({ page }) => {
  await open(page, '/')
  const strip = page.getByRole('group', { name: 'Engine health' })

  await expect(strip.locator('a.lane-alarm')).toBeVisible()
  await expect(strip.locator('.lane:not(.lane-alarm)').first()).toBeVisible()
  await expect(strip.getByRole('combobox', { name: 'Throughput window' })).toBeVisible()
})
