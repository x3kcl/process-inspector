// Drill-down into a collapsed sub-process (SPEC §4 Stage 2): the box shows the worst state of the
// steps inside it, a step picked anywhere on the page opens the plane it is drawn on, and a call
// activity links to the child instance it started. Hermetic; the BPMN is the harness fixture and
// the marker ids are what the BFF answers for it on a real engine.
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scanA11y } from './a11y'

const XML = readFileSync(
  new URL('../../docker/processes/demo-subprocess.bpmn20.xml', import.meta.url),
  'utf8',
)
const ENGINE = { id: 'eng1', name: 'Payments DEV', environment: 'dev', reachable: true }
const START = '2026-12-01T07:00:00Z'
const END = '2026-12-01T07:00:01Z'
const done = (activityId: string, activityType: string) => ({
  activityId,
  activityType,
  startTime: START,
  endTime: END,
  durationMs: 1000,
})

const FAILED = {
  vitals: {
    status: 'FAILED',
    currentActivities: [
      { activityId: 'fulfil', activityName: 'Fulfil order', activityType: 'subProcess' },
      { activityId: 'charge' },
    ],
    whyStuck: {
      exceptionFirstLine: 'Error while evaluating expression',
      failingActivityId: 'charge',
      deadLetterJobs: 1,
      retryingJobs: 0,
    },
  },
  active: ['fulfil', 'charge'],
  deadLetter: ['charge'],
  timeline: [
    done('start', 'startEvent'),
    done('flow1', 'sequenceFlow'),
    { activityId: 'fulfil', activityType: 'subProcess', startTime: START },
    done('fulfilStart', 'startEvent'),
    done('inner1', 'sequenceFlow'),
    done('prepare', 'serviceTask'),
    done('inner2', 'sequenceFlow'),
  ],
}

const WAITING = {
  vitals: {
    status: 'ACTIVE',
    currentActivities: [
      { activityId: 'fulfil', activityName: 'Fulfil order', activityType: 'subProcess' },
      { activityId: 'confirm', activityName: 'Confirm shipment', activityType: 'userTask' },
    ],
  },
  active: ['fulfil', 'confirm'],
  deadLetter: [],
  timeline: [],
}

const IN_CHILD = {
  vitals: {
    status: 'ACTIVE',
    currentActivities: [
      { activityId: 'callReview', activityName: 'Review in child', activityType: 'callActivity' },
    ],
  },
  active: ['callReview'],
  deadLetter: [],
  timeline: [
    done('fulfil', 'subProcess'),
    done('flow2', 'sequenceFlow'),
    {
      activityId: 'callReview',
      activityType: 'callActivity',
      startTime: START,
      calledProcessInstanceId: 'child-1',
    },
  ],
}

async function open(page: Page, run: typeof FAILED | typeof WAITING | typeof IN_CHILD, tab = '') {
  const base = '/api/instances/eng1/inst-1'
  const identity = { engineId: 'eng1', processInstanceId: 'inst-1', startTime: START }
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      const json =
        pathname === '/api/me'
          ? { role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } }
          : pathname === '/api/engines'
            ? [ENGINE]
            : pathname === '/api/bulk'
              ? []
              : pathname === base
                ? { ...identity, ...run.vitals }
                : pathname === '/api/instances/eng1/child-1'
                  ? {
                      engineId: 'eng1',
                      processInstanceId: 'child-1',
                      startTime: START,
                      status: 'ACTIVE',
                      superProcessInstanceId: 'inst-1',
                    }
                  : pathname === `${base}/diagram`
                    ? {
                        xml: XML,
                        activeActivityIds: run.active,
                        deadLetterActivityIds: run.deadLetter,
                      }
                    : pathname === `${base}/timeline`
                      ? { activities: run.timeline, total: run.timeline.length, truncated: false }
                      : pathname === `${base}/jobs`
                        ? {
                            executable: [],
                            timer: [],
                            suspended: [],
                            deadLetter: run.deadLetter.map((elementId) => ({
                              id: `dl-${elementId}`,
                              elementId,
                              retries: 0,
                            })),
                          }
                        : {}
      await route.fulfill({ json })
    },
  )
  await page.goto(`/inspect/eng1/inst-1${tab}`)
  await expect(shape(page, 'fulfil')).toBeVisible()
}

const shape = (page: Page, id: string) =>
  page.locator(`.diagram-canvas g.djs-shape[data-element-id="${id}"]`)
const crumbs = (page: Page) => page.locator('.diagram-canvas li').filter({ visible: true })

test('a collapsed box shows the failure inside it; drilling in shows the failed step', async ({
  page,
}) => {
  await open(page, FAILED)
  await expect(shape(page, 'fulfil')).toHaveClass(/marker-deadletter/)
  await expect(
    page.getByRole('img', { name: 'dead-letter job inside this sub-process' }),
  ).toBeVisible()
  await scanA11y(page, 'collapsed sub-process with a failure inside')

  await page.getByRole('button', { name: 'Open Fulfil order' }).click()
  await expect(shape(page, 'charge')).toBeVisible()
  await expect(shape(page, 'charge')).toHaveClass(/marker-deadletter/)
  await expect(shape(page, 'fulfil')).toBeHidden()
  await expect(crumbs(page)).toHaveText(['Demo Collapsed Sub-process', 'Fulfil order'])
  // The opened plane is fitted like a first import: its steps start centred, not in the corner.
  const canvas = await page.locator('.diagram-canvas').boundingBox()
  const first = await shape(page, 'fulfilStart').boundingBox()
  const last = await shape(page, 'fulfilEnd').boundingBox()
  if (canvas === null || first === null || last === null) throw new Error('nothing drawn')
  const left = first.x - canvas.x
  const right = canvas.x + canvas.width - (last.x + last.width)
  expect(Math.abs(left - right)).toBeLessThan(30)
  await scanA11y(page, 'opened sub-process with breadcrumbs')

  await page.getByRole('link', { name: 'Demo Collapsed Sub-process' }).click()
  await expect(shape(page, 'fulfil')).toBeVisible()
  await expect(shape(page, 'charge')).toBeHidden()
})

test('one click from the failure banner opens the failed step, also a second time', async ({
  page,
}) => {
  await open(page, FAILED)
  const show = page.locator('.why-stuck').getByRole('button', { name: 'show charge on diagram' })
  await show.click()
  await expect(shape(page, 'charge')).toBeVisible()
  await expect(shape(page, 'charge')).toHaveClass(/marker-selected/)

  await page.getByRole('link', { name: 'Demo Collapsed Sub-process' }).click()
  await expect(shape(page, 'charge')).toBeHidden()
  await show.click()
  await expect(shape(page, 'charge')).toBeVisible()
})

test('"show on diagram" of a job row opens the sub-process the step is in', async ({ page }) => {
  await open(page, FAILED, '?tab=errors-jobs')
  await page
    .locator('details.lane-deadLetter')
    .getByRole('button', { name: 'show on diagram' })
    .click()
  await expect(shape(page, 'charge')).toBeVisible()
  // The whole diagram scrolls into view, the way back included, although the row is selected too.
  await expect(page.locator('.diagram-slot')).toBeInViewport({ ratio: 0.98 })
})

test('a click on the empty plane keeps it open', async ({ page }) => {
  await open(page, FAILED)
  await page.getByRole('button', { name: 'Open Fulfil order' }).click()
  await expect(shape(page, 'charge')).toBeVisible()
  await page.locator('.diagram-canvas').click({ position: { x: 5, y: 150 } })
  await shape(page, 'prepare').click()
  await expect(shape(page, 'prepare')).toHaveClass(/marker-selected/)
  await expect(shape(page, 'charge')).toBeVisible()
})

test('one click from the waiting line opens the step the run waits on', async ({ page }) => {
  await open(page, WAITING)
  await expect(shape(page, 'fulfil')).toHaveClass(/marker-active/)
  // The box itself is no step: only the task inside it gets a button.
  await expect(page.locator('.waiting-for').getByRole('button')).toHaveText([
    'show Confirm shipment on diagram',
  ])
  await page.getByRole('button', { name: 'show Confirm shipment on diagram' }).click()
  await expect(shape(page, 'confirm')).toBeVisible()
  await expect(shape(page, 'confirm')).toHaveClass(/marker-active/)
})

test('a call activity links to its child instance, and the child back', async ({ page }) => {
  await open(page, IN_CHILD)
  await scanA11y(page, 'call activity with a child link')
  await page.getByRole('link', { name: 'Open child instance child-1' }).click()
  await expect(page).toHaveURL(/\/inspect\/eng1\/child-1$/)
  await page.getByRole('link', { name: /parent instance/ }).click()
  await expect(page).toHaveURL(/\/inspect\/eng1\/inst-1$/)
})
