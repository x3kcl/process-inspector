// #991: an operator reaches a case without knowing its id: the running count on the Cases page
// opens the list of those cases, a row opens the case page. Axe-clean in both themes, also with
// every engine note and an empty result. Hermetic (mocked BFF, signed-in VIEWER).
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

const ENGINE = {
  id: 'eng1',
  name: 'Engine eng1',
  environment: 'dev',
  mode: 'FULL',
  reachable: true,
  engineVersion: '7.1.0',
  capabilities: { scopeType: true },
}

const DEFINITIONS = {
  definitions: [
    {
      engineId: 'eng1',
      definitionId: 'def-2',
      key: 'claimCase',
      name: 'Claim case',
      version: 2,
      kind: 'CMMN',
      runningCount: 1,
    },
  ],
  perEngine: { eng1: { ok: true } },
  countsBounded: false,
}

const FOUND = {
  rows: [
    {
      engineId: 'eng1',
      caseInstanceId: 'case-1',
      businessKey: 'ORDER 1',
      state: 'ACTIVE',
      startTime: '2026-12-01T10:00:00Z',
      caseDefinitionId: 'def-2',
      caseDefinitionKey: 'claimCase',
      caseDefinitionVersion: 2,
    },
  ],
  engines: [{ engineId: 'eng1', outcome: 'READ', read: 1, total: 21 }],
  nextCursor: 'next',
}

const NOT_FOUND = {
  rows: [],
  engines: [
    { engineId: 'eng1', outcome: 'READ', read: 0, total: 0 },
    { engineId: 'eng2', outcome: 'FAILED', read: 0, total: 0, error: 'timed out' },
    { engineId: 'eng3', outcome: 'FILTER_IGNORED', read: 0, total: 0 },
    { engineId: 'eng4', outcome: 'NO_CMMN', read: 0, total: 0 },
  ],
}

async function mockBff(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (pathname === '/api/me') {
        await route.fulfill({ json: VIEWER })
      } else if (pathname === '/api/meta') {
        await route.fulfill({ json: { ticketUrlTemplate: null } })
      } else if (pathname === '/api/engines') {
        await route.fulfill({ json: [ENGINE] })
      } else if (pathname === '/api/definitions') {
        await route.fulfill({ json: DEFINITIONS })
      } else if (pathname === '/api/cases') {
        const known = searchParams.get('caseDefinitionKey') === 'claimCase'
        await route.fulfill({ json: known ? FOUND : NOT_FOUND })
      } else {
        await route.fulfill({ json: [] })
      }
    },
  )
}

for (const theme of ['light', 'dark'] as const) {
  test(`the running count opens the case list, a row opens the case (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    await mockBff(page)

    await page.goto('/cases')
    await page.getByRole('link', { name: 'Running cases of claimCase: 1' }).click()

    await expect(page).toHaveURL(/\/cases\/instances\?engine=eng1&key=claimCase&definition=def-2$/)
    await expect(page.getByRole('heading', { name: 'Case instances' })).toBeVisible()
    const row = page.getByRole('table', { name: 'Case instances' }).getByRole('row').nth(1)
    await expect(row).toContainText('ORDER 1')
    await expect(page.getByText('Showing 1 of 21 cases.')).toBeVisible()
    await scanA11y(page, `case instances (${theme})`)

    await page.getByLabel('Case definition key').fill('nope')
    await page.getByLabel('Case definition key').press('Enter')
    await expect(
      page.getByText('No running cases with case definition key nope on eng1.'),
    ).toBeVisible()
    await expect(page.getByText('eng2: not read. timed out')).toBeVisible()
    await scanA11y(page, `empty case list with engine notes (${theme})`)

    await page.getByLabel('Case definition key').fill('claimCase')
    await page.getByRole('button', { name: 'Apply filters' }).click()
    await page.getByRole('link', { name: 'case-1', exact: true }).click()
    await expect(page).toHaveURL(/\/case\/eng1\/case-1$/)
  })
}
