// P-32b/P-32c (#903, #904) and P-36 (#905): the way an operator reaches the Jobs page (a lane
// chip of the engine strip) and the Cases page (main navigation), axe-clean in both themes.
// The dark theme is the one that bites: links outside a table and the lane chips had no
// theme colour of their own. Hermetic (mocked BFF, signed-in VIEWER).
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
  jobLanes: { executable: 1, timer: 2, suspended: 3, deadletter: 4, history: 5 },
  capabilities: { scopeType: true },
}

const JOBS = {
  rows: [
    {
      engineId: 'eng1',
      jobId: 'job-1',
      processInstanceId: 'inst-1',
      processDefinitionId: 'orderFlow:3:abc',
      elementId: 'chargeCard',
      retries: 0,
      exceptionMessage: 'card declined',
      createTime: '2026-12-01T10:00:00Z',
    },
  ],
  cappedEngines: [],
}

const DEFINITIONS = {
  definitions: [
    {
      engineId: 'eng1',
      definitionId: 'claimCase:2:def',
      key: 'claimCase',
      name: 'Claim case',
      version: 2,
      kind: 'CMMN',
      runningCount: 7,
    },
  ],
  perEngine: { eng1: { ok: true } },
  countsBounded: false,
}

async function mockBff(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/me') {
        await route.fulfill({ json: VIEWER })
      } else if (pathname === '/api/meta') {
        await route.fulfill({ json: { ticketUrlTemplate: null } })
      } else if (pathname === '/api/engines') {
        await route.fulfill({ json: [ENGINE] })
      } else if (pathname === '/api/jobs') {
        await route.fulfill({ json: JOBS })
      } else if (pathname === '/api/definitions') {
        await route.fulfill({ json: DEFINITIONS })
      } else {
        await route.fulfill({ json: [] })
      }
    },
  )
}

for (const theme of ['light', 'dark'] as const) {
  test(`a lane chip opens Jobs, the nav opens Cases (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    await mockBff(page)

    await page.goto('/')

    await page.getByRole('link', { name: 'dead-letter 4' }).click()
    await expect(page).toHaveURL(/\/jobs\?engine=eng1&lane=deadletter$/)
    await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible()
    await expect(page.getByRole('table', { name: 'Jobs' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Job views' })).toBeVisible()
    await scanA11y(page, `jobs page from the DLQ chip (${theme})`)

    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Cases', exact: true })
      .click()
    await expect(page).toHaveURL(/\/cases$/)
    await expect(page.getByRole('heading', { name: 'Cases' })).toBeVisible()
    await expect(page.getByRole('table', { name: 'Case definitions' })).toBeVisible()
    await scanA11y(page, `cases page from the main navigation (${theme})`)
  })
}
