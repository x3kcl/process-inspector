// #983: the why-stuck banner in both themes, on the instance page and on the case page. Its red
// tint was a literal light colour, so the dark theme put light text on it. The stub carries every
// part of the banner: exception class, first line, root cause, activity, failure time, button.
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

const INSTANCE = '/api/instances/eng1/p-1'
const CASE = '/api/cases/eng1/case-1'

const VITALS = {
  compositeId: 'eng1:p-1',
  engineId: 'eng1',
  processInstanceId: 'p-1',
  definitionKey: 'payment',
  definitionVersion: 3,
  processDefinitionId: 'payment:3:abc',
  startTime: '2026-07-07T07:00:00Z',
  status: 'FAILED',
  flags: { ended: false, suspended: false, hasDeadLetterJobs: true, hasFailingJobs: false },
  whyStuck: {
    exceptionClass: 'org.flowable.common.engine.api.FlowableException',
    exceptionFirstLine: 'Error while evaluating expression: ${amount / divisor}',
    rootCause: 'java.lang.ArithmeticException: / by zero',
    failingActivityId: 'charge',
    failureTime: '2026-07-07T07:05:00Z',
    deadLetterJobs: 1,
    retryingJobs: 1,
    retriesRemaining: 2,
  },
  waitingFor: [{ kind: 'TIMER', activityId: 'cooling', dueDate: '2026-12-28T10:00:00Z' }],
}

const DEAD_LETTER_JOB = {
  id: 'dl-1',
  elementId: 'charge',
  elementName: 'Charge card',
  exceptionMessage: 'Error while evaluating expression: ${amount / divisor}',
  retries: 0,
  processInstanceId: 'p-1',
}

async function open(page: Page, theme: string, path: string): Promise<void> {
  await page.addInitScript((t) => {
    localStorage.setItem('inspector.theme', t)
  }, theme)
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname === '/api/me') return route.fulfill({ json: ADMIN })
      if (pathname === INSTANCE) return route.fulfill({ json: VITALS })
      if (pathname === `${INSTANCE}/jobs`) {
        return route.fulfill({
          json: { executable: [], timer: [], suspended: [], deadLetter: [DEAD_LETTER_JOB] },
        })
      }
      if (pathname === CASE) {
        const vitals = STUBS[CASE] as Record<string, unknown>
        return route.fulfill({
          json: {
            ...vitals,
            state: 'ACTIVE',
            ended: false,
            failing: {
              deadLetterJobCount: 1,
              failingElementName: 'Failing service',
              firstException: 'Unknown property used in expression: ${nonExistentBean}',
              jobs: [{ id: 'dl-1', elementName: 'Failing service' }],
            },
          },
        })
      }
      return route.fulfill({ json: STUBS[pathname] ?? [] })
    },
  )
  await page.goto(path)
}

for (const theme of ['light', 'dark']) {
  test(`the why-stuck banner of an instance is axe-clean (${theme})`, async ({ page }) => {
    await open(page, theme, '/inspect/eng1/p-1?tab=errors-jobs')

    const banner = page.locator('.why-stuck')
    await expect(banner).toContainText('org.flowable.common.engine.api.FlowableException')
    await expect(banner).toContainText('Caused by: java.lang.ArithmeticException: / by zero')
    await expect(banner.getByRole('button', { name: /Retry/ })).toBeVisible()
    // The chip under the banner had the same defect.
    await expect(page.locator('.waiting-chip')).toContainText('timer due')

    await scanA11y(page, `why-stuck banner, instance (${theme})`)
  })

  test(`the why-stuck panel of a case is axe-clean (${theme})`, async ({ page }) => {
    await open(page, theme, '/case/eng1/case-1')

    const panel = page.locator('.case-why-stuck')
    await expect(panel).toContainText('Failing service')
    await expect(panel).toContainText('nonExistentBean')

    await scanA11y(page, `why-stuck panel, case (${theme})`)
  })
}
