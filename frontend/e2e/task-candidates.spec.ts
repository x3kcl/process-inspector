// #992: who may take an unassigned task, in a real browser: on the Tasks tab of an instance at
// once, in the task browser behind a button that works from the keyboard. Light and dark theme,
// each settled state axe-scanned. Hermetic (stubBff plus the two task lists and the links).
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'
import { stubBff } from './smokeStub'

const NAMES = ['Approve invoice', 'File invoice', 'Pay invoice']
const GROUP = [{ family: 'groups', identityId: 'finance', type: 'candidate' }]

/** t1 has a candidate group, t2 has none, the read for t3 fails. */
async function mockTasks(page: Page, theme: string): Promise<void> {
  await page.addInitScript((t) => {
    localStorage.setItem('inspector.theme', t)
  }, theme)
  await stubBff(page)
  await page.route(
    (url) => /^\/api\/(tasks\/|instances\/eng1\/inst-1\/tasks$)/.test(url.pathname),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/tasks/browse') {
        const rows = NAMES.map((name, i) => ({
          engineId: 'eng1',
          taskId: `t${String(i + 1)}`,
          name,
          processInstanceId: 'inst-1',
        }))
        await route.fulfill({ json: { rows, cappedEngines: [] } })
      } else if (pathname.endsWith('/tasks')) {
        const tasks = NAMES.map((name, i) => ({ id: `t${String(i + 1)}`, name, state: 'ACTIVE' }))
        await route.fulfill({ json: { tasks, total: 3, truncated: false } })
      } else if (pathname.includes('/t3/')) {
        await route.fulfill({
          status: 403,
          contentType: 'application/problem+json',
          json: { title: 'Forbidden', detail: 'Access Denied' },
        })
      } else {
        await route.fulfill({ json: pathname.includes('/t1/') ? GROUP : [] })
      }
    },
  )
}

for (const theme of ['light', 'dark'] as const) {
  test(`Tasks tab names the candidates of unassigned tasks (${theme})`, async ({ page }) => {
    await mockTasks(page, theme)
    await page.goto('/inspect/eng1/inst-1?tab=tasks')
    await expect(page.getByRole('row', { name: /Approve invoice/ })).toContainText(
      'Candidate groups: finance',
    )
    await expect(page.getByRole('row', { name: /File invoice/ })).toContainText(
      'No candidate user or group is set on this task.',
    )
    await expect(page.getByRole('row', { name: /Pay invoice/ })).toContainText(
      'Candidates unavailable:',
    )
    await scanA11y(page, `tasks tab with candidates (${theme})`)
  })

  test(`task browser shows candidates from the keyboard (${theme})`, async ({ page }) => {
    await mockTasks(page, theme)
    await page.goto('/task-browser')
    for (const [name, text] of [
      ['Approve invoice', 'Candidate groups: finance'],
      ['File invoice', 'No candidate user or group is set on this task.'],
      ['Pay invoice', 'Candidates unavailable:'],
    ]) {
      const row = page.getByRole('row', { name: new RegExp(name) })
      const button = row.getByRole('button', { name: new RegExp(`^Candidates of ${name}`) })
      await button.focus()
      await page.keyboard.press('Enter')
      await expect(row.getByRole('status')).toContainText(text)
      await expect(button).toBeFocused()
      await expect(button).toHaveAttribute('aria-expanded', 'true')
    }
    await scanA11y(page, `task browser with candidates open (${theme})`)
  })
}
