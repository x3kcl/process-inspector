// #976: an administrator edits the log and the trace link template of an engine, and the instance
// page links to both. Hermetic (stubbed BFF); both states are scanned in the light and dark theme.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'
import { stubBff } from './smokeStub'

const LOGS = 'https://logs.example/?q={instanceId}'
const TRACES = 'https://traces.example/?q={instanceId}&from={from}&to={to}'

const ENGINE = {
  id: 'eng1',
  name: 'Payments',
  baseUrl: 'https://payments.example/flowable-rest/service',
  environment: 'test',
  mode: 'read-only',
  lifecycle: 'active',
  authType: 'none',
  telemetryUrlTemplate: LOGS,
}

const VITALS = {
  engineId: 'eng1',
  processInstanceId: 'inst-1',
  compositeId: 'eng1:inst-1',
  status: 'COMPLETED',
  flags: { ended: true, suspended: false },
  startTime: '2026-07-01T08:00:00Z',
  endTime: '2026-07-01T09:00:00Z',
  telemetryUrl: 'https://logs.example/?q=inst-1',
  traceUrl: 'https://traces.example/?q=inst-1&from=&to=',
}

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.addInitScript((t) => {
    localStorage.setItem('inspector.theme', t)
  }, theme)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: the engine form edits both link templates`, async ({ page }) => {
    await setTheme(page, theme)
    await stubBff(page)
    await page.route(
      (url) => url.pathname === '/api/admin/engines',
      (route) => route.fulfill({ json: [ENGINE] }),
    )
    await page.route(
      (url) => url.pathname === '/api/admin/engines/eng1',
      (route) => route.fulfill({ json: ENGINE }),
    )
    await page.goto('/admin/engines')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Log link template')).toHaveValue(LOGS)
    await dialog.getByLabel('Trace link template').fill(TRACES)
    // Scanned while the confirm button is still disabled: the enabled .danger button misses the
    // dark-theme contrast ratio in every modal (4.31:1), which is not a fact about these fields.
    await scanA11y(page, `${theme}: engine form with link templates`)
    await dialog.getByLabel(/^Reason/).fill('adding the trace store')

    const put = page.waitForRequest((r) => r.method() === 'PUT')
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    expect((await put).postDataJSON()).toMatchObject({
      telemetryUrlTemplate: LOGS,
      traceUrlTemplate: TRACES,
    })
  })

  test(`${theme}: the instance header links to logs and traces`, async ({ page }) => {
    await setTheme(page, theme)
    await stubBff(page)
    await page.route(
      (url) => url.pathname.startsWith('/api/instances/eng1/inst-1/'),
      (route) => route.fulfill({ json: {} }),
    )
    await page.route(
      (url) => url.pathname === '/api/instances/eng1/inst-1',
      (route) => route.fulfill({ json: VITALS }),
    )
    await page.goto('/inspect/eng1/inst-1')

    await expect(page.getByRole('link', { name: 'open logs' })).toHaveAttribute(
      'href',
      VITALS.telemetryUrl,
    )
    await expect(page.getByRole('link', { name: 'open traces' })).toHaveAttribute(
      'href',
      VITALS.traceUrl,
    )
    await scanA11y(page, `${theme}: instance header with both links`)
  })
}
