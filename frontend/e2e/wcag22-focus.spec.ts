// P-44c (#956): two of the WCAG 2.2 deltas.
// (1) SC 2.4.11, focus not obscured: walking a page with Tab never puts the focused control
//     under the closed Operations bar (position: fixed at the bottom of the viewport).
// (2) A gated action is shown disabled with its reason, so its label must stay readable: every
//     visible disabled button reaches a contrast of 4.5:1 in the light and the dark theme.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'
import { ADMIN, stubBff } from './smokeStub'

const SEARCH_ROWS = Array.from({ length: 40 }, (_, i) => ({
  compositeId: `eng1:p-${String(i)}`,
  engineId: 'eng1',
  processInstanceId: `p-${String(i)}`,
  businessKey: `order-${String(i)}`,
  processDefinitionKey: 'payment',
  definitionVersion: 3,
  status: 'FAILED',
  flags: { hasDeadLetterJobs: true },
  startTime: '2026-07-07T03:00:00Z',
}))

const AUDIT_ROWS = Array.from({ length: 40 }, (_, i) => ({
  id: `00000000-0000-0000-0000-0000000000${String(i).padStart(2, '0')}`,
  ts: '2026-11-16T02:30:00Z',
  actor: 'operator',
  action: 'retry-job',
  engineId: 'eng1',
  instanceId: `p-${String(i)}`,
  outcome: 'ok',
  httpStatus: 200,
  reason: 'divisor fixed',
}))

/** stubBff plus the bodies this spec needs; a later route wins over an earlier one. */
async function stub(page: Page, me: object): Promise<void> {
  await stubBff(page)
  await page.route(
    (url) => ['/api/me', '/api/search', '/api/audit', '/api/bulk'].includes(url.pathname),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/me') await route.fulfill({ json: me })
      else if (pathname === '/api/audit') await route.fulfill({ json: AUDIT_ROWS })
      // One finished job: the Operations bar only shows once there is a job to list.
      else if (pathname === '/api/bulk')
        await route.fulfill({
          json: [{ id: 'job-1', state: 'COMPLETED', verb: 'retry-job', items: [] }],
        })
      else
        await route.fulfill({
          json: {
            rows: SEARCH_ROWS,
            perEngine: { eng1: { ok: true, fetched: 40, total: 40 } },
            statusCounts: { FAILED: 40 },
          },
        })
    },
  )
}

async function settle(page: Page): Promise<void> {
  await expect(page.getByRole('main')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('main').getByText('Loading…', { exact: true })).toHaveCount(0)
}

test('a control focused with Tab is never under the closed Operations bar', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await stub(page, ADMIN)
  const covered: string[] = []

  for (const path of ['/search', '/audit']) {
    await page.goto(path)
    await settle(page)
    await expect(page.locator('.ops-drawer')).toBeVisible()
    let outsideDrawer = 0
    for (let press = 1; press <= 60; press++) {
      await page.keyboard.press('Tab')
      const state = await page.evaluate(() => {
        const el = document.activeElement
        const bar = document.querySelector('.ops-drawer')
        if (el === null || el === document.body || bar === null) return 'none'
        if (bar.contains(el)) return 'drawer'
        const a = el.getBoundingClientRect()
        const b = bar.getBoundingClientRect()
        const apart =
          a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right
        if (apart) return 'clear'
        const name = (el.textContent.trim() || el.getAttribute('aria-label')) ?? el.className
        return `${el.tagName.toLowerCase()} "${name.slice(0, 40)}"`
      })
      if (state !== 'none' && state !== 'drawer') outsideDrawer++
      if (state !== 'none' && state !== 'drawer' && state !== 'clear') {
        covered.push(`${path} after ${String(press)} Tab: ${state}`)
      }
    }
    // The walk did reach controls of the page, so an empty list means something.
    expect(outsideDrawer).toBeGreaterThanOrEqual(20)
    if (path === '/audit') await scanA11y(page, 'operations log with 40 rows')
  }

  expect(covered).toEqual([])
})

for (const theme of ['light', 'dark'] as const) {
  test(`disabled buttons on the instance page keep a readable label (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 700 })
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    await stub(page, { username: 'vera', role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } })
    await page.goto('/inspect/eng1/inst-1')
    await settle(page)
    await expect(page.locator('button:disabled').first()).toBeVisible()

    const report = await page.evaluate(() => {
      type Rgba = [number, number, number, number]
      const parse = (value: string): Rgba | null => {
        const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value)
        return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 1] : null
      }
      const over = (top: Rgba, under: Rgba): Rgba => [
        top[0] * top[3] + under[0] * (1 - top[3]),
        top[1] * top[3] + under[1] * (1 - top[3]),
        top[2] * top[3] + under[2] * (1 - top[3]),
        1,
      ]
      const luminance = (c: Rgba): number => {
        const [r, g, b] = [c[0], c[1], c[2]].map((v) => {
          const s = v / 255
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const checked: string[] = []
      const failing: string[] = []
      for (const button of document.querySelectorAll<HTMLButtonElement>('button:disabled')) {
        if (!button.checkVisibility({ visibilityProperty: true })) continue
        // Backgrounds from the page down to the button; opacity fades the label into them.
        const chain: Element[] = []
        for (let el: Element | null = button; el !== null; el = el.parentElement) chain.unshift(el)
        let background: Rgba = [255, 255, 255, 1]
        let opacity = 1
        let unknown = ''
        for (const el of chain) {
          const style = getComputedStyle(el)
          const layer = parse(style.backgroundColor)
          if (layer === null) unknown = style.backgroundColor
          else background = over(layer, background)
          if (style.backgroundImage !== 'none') unknown = style.backgroundImage
          opacity *= Number(style.opacity)
        }
        const ink = parse(getComputedStyle(button).color)
        const name = button.textContent.trim().slice(0, 40)
        if (ink === null || unknown !== '') {
          failing.push(`"${name}": colour not readable by this check (${unknown})`)
          continue
        }
        const shown = over([ink[0], ink[1], ink[2], ink[3] * opacity], background)
        const [hi, lo] = [luminance(shown), luminance(background)].sort((a, b) => b - a)
        const ratio = (hi + 0.05) / (lo + 0.05)
        checked.push(name)
        if (ratio < 4.5) failing.push(`"${name}": contrast ${ratio.toFixed(2)}`)
      }
      return { checked, failing }
    })

    expect(report.checked.length).toBeGreaterThanOrEqual(3)
    expect(report.failing).toEqual([])
  })
}
