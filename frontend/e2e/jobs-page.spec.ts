// #979 to #982: filters, paging, bulk retry and views of the Jobs page in a real browser,
// axe-clean in both themes. Hermetic (mocked BFF, signed-in OPERATOR).
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const ME = {
  username: 'olga',
  role: 'OPERATOR',
  engineRoles: { eng1: 'OPERATOR' },
  registryAdmin: false,
  accessAdmin: false,
  breakGlass: false,
}
const ENGINE = {
  id: 'eng1',
  name: 'Engine eng1',
  environment: 'dev',
  mode: 'read-write',
  reachable: true,
}
const job = (id: string) => ({
  engineId: 'eng1',
  jobId: id,
  processInstanceId: `inst-${id}`,
  processDefinitionId: 'orderFlow:3:abc',
  elementId: 'chargeCard',
  retries: 0,
  exceptionMessage: 'card declined',
  createTime: '2026-12-01T10:00:00Z',
})
const VIEWS = [{ id: 1, name: 'Charge failures', page: 'jobs', search: 'lane=deadletter' }]
const TEAM = [
  { id: 2, name: 'Team timers', page: 'jobs', search: 'lane=timer', author: 'olga' },
  { id: 3, name: 'Team failures', page: 'search', search: 'status=FAILED', author: 'olga' },
]

interface Seen {
  jobs: string[]
  bulk: unknown[]
}

async function mockBff(page: Page): Promise<Seen> {
  const seen: Seen = { jobs: [], bulk: [] }
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url())
      const method = route.request().method()
      const json: Record<string, unknown> = {
        '/api/me': ME,
        '/api/meta': { ticketUrlTemplate: null },
        '/api/engines': [ENGINE],
        '/api/views': VIEWS,
        '/api/team-views': TEAM,
      }
      if (url.pathname === '/api/jobs') {
        seen.jobs.push(url.search)
        const second = url.searchParams.has('cursor')
        await route.fulfill({
          json: {
            rows: second ? [job('job-3')] : [job('job-1'), job('job-2')],
            cappedEngines: second ? [] : ['eng1'],
            positions: [{ engineId: 'eng1', read: second ? 3 : 2, total: 3 }],
            ...(second ? {} : { nextCursor: 'c1' }),
          },
        })
      } else if (url.pathname === '/api/bulk' && method === 'POST') {
        seen.bulk.push(route.request().postDataJSON())
        await route.fulfill({ json: { id: 'b1b1b1b1-0000', totalItems: 3 } })
      } else {
        await route.fulfill({ json: json[url.pathname] ?? [] })
      }
    },
  )
  return seen
}

for (const theme of ['light', 'dark'] as const) {
  test(`filters, pages, views and bulk retry on the Jobs page (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('inspector.theme', t)
    }, theme)
    const seen = await mockBff(page)

    await page.goto('/jobs')
    await expect(page.getByRole('link', { name: 'Team failures' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Team timers' })).toBeVisible()
    await page.getByRole('link', { name: 'Charge failures' }).click()
    await expect(page).toHaveURL(/\/jobs\?lane=deadletter$/)

    await page.getByLabel('Element id').fill('chargeCard')
    await page.getByLabel('Element id').press('Enter')
    // The box follows the address, one navigation after the click.
    await page.getByLabel('With exception').click()
    await expect(page.getByLabel('With exception')).toBeChecked()
    await expect(page).toHaveURL(/element=chargeCard/)
    await expect.poll(() => seen.jobs.at(-1)).toContain('elementId=chargeCard')
    await expect.poll(() => seen.jobs.at(-1)).toContain('withException=true')

    await expect(page.getByText('Showing 2 of 3 jobs.')).toBeVisible()
    await page.getByRole('button', { name: 'Load more jobs' }).click()
    await expect(page.getByText('Showing 3 of 3 jobs.')).toBeVisible()

    await page.getByRole('button', { name: 'Select all shown jobs' }).click()
    await expect(page.getByText('3 selected')).toBeVisible()
    await scanA11y(page, `jobs page with a selection (${theme})`)

    await page.getByRole('button', { name: 'Retry selected jobs' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel(/Why are you doing this/).fill('card provider is back')
    await scanA11y(page, `bulk retry dialog of the jobs page (${theme})`)
    await dialog.getByRole('button', { name: /^Retry/ }).click()
    await expect.poll(() => seen.bulk).toHaveLength(1)
    expect(seen.bulk[0]).toMatchObject({
      verb: 'retry-job',
      items: [
        { engineId: 'eng1', instanceId: 'inst-job-1', jobId: 'job-1' },
        { engineId: 'eng1', instanceId: 'inst-job-2', jobId: 'job-2' },
        { engineId: 'eng1', instanceId: 'inst-job-3', jobId: 'job-3' },
      ],
    })
  })
}
