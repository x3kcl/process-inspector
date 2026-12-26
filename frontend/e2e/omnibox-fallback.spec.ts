// P-40 (#871): an omnibox "not found" offers a business-key "contains" search and the process
// definitions whose key or name contains the text; the search rail's Definition key takes a
// fragment and asks when several definitions match. Hermetic (mocked BFF), light and dark.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const ENGINE = { id: 'eng1', name: 'Payments DEV', environment: 'dev', reachable: true }
const def = (key: string, name: string) => ({ engineId: 'eng1', key, name, kind: 'BPMN' })

async function mockBff(page: Page): Promise<string[]> {
  const catalogReads: string[] = []
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url())
      switch (url.pathname) {
        case '/api/me':
          await route.fulfill({ json: { role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } } })
          return
        case '/api/engines':
          await route.fulfill({ json: [ENGINE] })
          return
        case '/api/triage':
          await route.fulfill({
            json: {
              asOf: '2026-07-08T08:16:00Z',
              statusCounts: {},
              errorGroups: [],
              engines: [ENGINE],
              perEngine: { eng1: { ok: true } },
            },
          })
          return
        case '/api/resolve':
          await route.fulfill({
            json: { query: 'ment', matches: [], perEngine: { eng1: { ok: true } } },
          })
          return
        case '/api/definitions':
          catalogReads.push(url.search)
          await route.fulfill({
            json: {
              definitions: [
                def('acmeOrderOrchestrator', 'Acme order orchestrator'),
                def('payment', 'Card payment'),
                def('paymentRefund', 'Refund'),
              ],
              perEngine: { eng1: { ok: true, fetched: 3, total: 3 } },
            },
          })
          return
        case '/api/search':
          await route.fulfill({
            json: { rows: [], perEngine: { eng1: { ok: true, fetched: 0, total: 0 } } },
          })
          return
        default:
          await route.fulfill({ json: [] })
      }
    },
  )
  return catalogReads
}

for (const theme of ['light', 'dark'] as const) {
  test(`a not-found omnibox text leads on to a search, and the rail takes a fragment (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    const catalogReads = await mockBff(page)
    await page.goto('/')

    const box = page.getByPlaceholder(/Paste an ID or business key/)
    await box.fill('ment')
    await box.press('Enter')

    const panel = page.getByRole('region', { name: 'Resolve results' })
    await expect(panel).toHaveText(
      /^Search business keys containing “ment”.*No ID and no whole business key matches “ment” on any reachable engine/,
    )
    await expect(
      panel.getByRole('link', { name: 'Search business keys containing “ment”' }),
    ).toHaveAttribute('href', '/search?businessKeyLike=ment')
    await expect(panel.getByRole('link', { name: /paymentRefund/ })).toHaveAttribute(
      'href',
      '/search?definitionKey=paymentRefund',
    )
    await expect(panel.getByRole('link')).toHaveCount(3)
    await scanA11y(page, `omnibox not-found fallbacks (${theme})`)

    // Both fallbacks are reachable from the box by keyboard alone.
    await box.focus()
    await page.keyboard.press('Tab')
    await expect(panel.getByRole('link', { name: /business keys containing/ })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(panel.getByRole('link', { name: /payment —|payment\b/ }).first()).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/search\?definitionKey=payment$/)
    await expect(panel).toHaveCount(0)

    // The rail: a fragment with several matches asks; the pick submits the exact key.
    // (The rail collapses to chips whenever a search runs.)
    const openRail = page.getByRole('button', { name: 'Filters ▸' })
    await openRail.click()
    await page.getByLabel('Definition key').fill('refund')
    await page.getByRole('button', { name: /^Search/ }).click()
    await expect(page).toHaveURL(/definitionKey=paymentRefund/)

    await openRail.click()
    await page.getByLabel('Definition key').fill('ment')
    await page.getByRole('button', { name: /^Search/ }).click()
    const picks = page.getByRole('group', { name: 'Matching definitions' })
    await expect(picks.getByRole('button')).toHaveText([
      'payment — Card payment',
      'paymentRefund — Refund',
    ])
    // Search sits far below the field: focus moves to the first pick and brings it into view.
    await expect(picks.getByRole('button').first()).toBeFocused()
    await expect(picks).toBeInViewport()
    await scanA11y(page, `search rail definition pick list (${theme})`)
    await picks.getByRole('button', { name: /^payment — / }).click()
    await expect(page).toHaveURL(/definitionKey=payment(&|$)/)

    // One catalog read served the omnibox and every rail submit.
    expect(catalogReads).toEqual(['?latestOnly=true'])
  })
}
