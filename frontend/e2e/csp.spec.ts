// P-93b (#941): the app runs under the Content-Security-Policy nginx.conf sends, with no
// violation. The other specs run on the Vite dev server, which sends no policy (and whose inline
// React preamble a strict script-src would block), so this spec builds the app once with Vite's
// build() and answers every request itself: the built files with the nginx.conf policy as a
// header, like `location /` does (index.html for an unknown path), and a stubbed BFF like
// route-smoke.spec.ts. An init script collects `securitypolicyviolation` events; every route of
// the ONE route table must end with none, and so must the three heavy widgets (AG Grid, bpmn-js,
// CodeMirror) once they are mounted with data. No report endpoint: the events are the evidence.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { build } from 'vite'
import { ROUTE_TABLE } from '../src/routing/routeTable'
import { scanA11y } from './a11y'

// No @types/node in this repository (src/test-node-fs.d.ts): paths are plain strings.
const FRONTEND = new URL('..', import.meta.url).pathname

/** The policy of the `location /` block: the last Content-Security-Policy line of nginx.conf. */
const POLICY = [
  ...readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8').matchAll(
    /^\s*add_header Content-Security-Policy "([^"]+)" always;$/gm,
  ),
].map((match) => match[1])[1]

const ADMIN = {
  username: 'ada',
  role: 'ADMIN',
  engineRoles: { eng1: 'ADMIN' },
  registryAdmin: true,
  accessAdmin: true,
  breakGlass: false,
}

const SMOKE_STUBS: [RegExp, unknown][] = Object.entries(
  JSON.parse(readFileSync(new URL('./route-smoke-stubs.json', import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >,
).map(([pattern, body]) => [new RegExp(`^(?:${pattern})$`), body])

const shape = (id: string, x: number, width: number, height: number) =>
  `<bpmndi:BPMNShape id="di-${id}" bpmnElement="${id}"><omgdc:Bounds x="${String(x)}" y="0" width="${String(width)}" height="${String(height)}"/></bpmndi:BPMNShape>`
const BPMN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:omgdc="http://www.omg.org/spec/DD/20100524/DC"
  targetNamespace="http://example.com/test">
  <process id="orderFlow" isExecutable="true">
    <startEvent id="theStart" name="Start"/>
    <serviceTask id="charge" name="Charge"/>
    <endEvent id="theEnd" name="Done"/>
  </process>
  <bpmndi:BPMNDiagram id="di">
    <bpmndi:BPMNPlane id="plane" bpmnElement="orderFlow">
      ${shape('theStart', 0, 36, 36)}
      ${shape('charge', 100, 100, 60)}
      ${shape('theEnd', 300, 36, 36)}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</definitions>`

const JSON_VARIABLE = {
  name: 'payload',
  type: 'json',
  value: { orderId: 42, lines: ['a', 'b'] },
  masked: false,
  truncated: false,
  scope: 'global',
}

/** Bodies the widget tests need on top of the smoke stubs: `METHOD pathname` → JSON body. */
const WIDGET_DATA: Record<string, unknown> = {
  'POST /api/search': {
    rows: [
      {
        compositeId: 'eng1:inst-1',
        engineId: 'eng1',
        processInstanceId: 'inst-1',
        businessKey: 'order-42',
        processDefinitionKey: 'orderFlow',
        definitionVersion: 3,
        status: 'RUNNING',
        flags: {},
        protectedInstance: false,
        startTime: '2026-07-07T07:00:00Z',
      },
    ],
    perEngine: { eng1: { ok: true, fetched: 1, total: 1 } },
    statusCounts: { RUNNING: 1 },
  },
  'GET /api/instances/eng1/inst-1/diagram': {
    xml: BPMN_XML,
    activeActivityIds: ['charge'],
    deadLetterActivityIds: [],
  },
  'GET /api/instances/eng1/inst-1/variables': {
    source: 'RUNTIME',
    executionScopes: [],
    processVariables: [JSON_VARIABLE],
  },
  'GET /api/instances/eng1/inst-1/variables/payload': JSON_VARIABLE,
}

function stubBody(method: string, pathname: string, withWidgetData: boolean): unknown {
  const widget = withWidgetData ? WIDGET_DATA[`${method} ${pathname}`] : undefined
  if (widget !== undefined) return widget
  const stub = SMOKE_STUBS.find(([pattern]) => pattern.test(pathname))
  if (stub) return stub[1]
  if (pathname === '/api/me') return ADMIN
  if (pathname === '/api/meta') return { ticketUrlTemplate: null }
  return []
}

declare global {
  interface Window {
    cspViolations: string[]
  }
}

let dist = ''

test.beforeAll(async () => {
  test.setTimeout(300_000)
  dist = mkdtempSync(`${tmpdir()}/pi-csp-build-`)
  await build({ root: FRONTEND, logLevel: 'error', build: { outDir: dist, emptyOutDir: true } })
})

test.afterAll(() => {
  if (dist !== '') rmSync(dist, { recursive: true, force: true })
})

/** Serves the production build under the nginx.conf policy and stubs the BFF. */
async function serveBuild(page: Page, withWidgetData = false): Promise<void> {
  await page.addInitScript(() => {
    window.cspViolations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      window.cspViolations.push(
        `${event.effectiveDirective} blocked ${event.blockedURI} at ${event.sourceFile}:${String(event.lineNumber)}`,
      )
    })
  })
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) {
      await route.fulfill({ json: stubBody(request.method(), pathname, withWidgetData) })
      return
    }
    const file = `${dist}${pathname}`
    if (pathname.startsWith('/assets/')) {
      // nginx.conf `location /assets/`: the file or a clean 404, never the shell.
      await (existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 }))
      return
    }
    // `try_files $uri /index.html`: a file of the build, else the shell (no route is a build folder).
    const served = pathname !== '/' && existsSync(file) ? file : `${dist}/index.html`
    await route.fulfill({ path: served, headers: { 'Content-Security-Policy': POLICY } })
  })
}

async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('main')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('main').getByText('Loading…', { exact: true })).toHaveCount(0)
}

const violations = (page: Page): Promise<string[]> => page.evaluate(() => window.cspViolations)

test('the policy under test allows no unsafe script source', () => {
  const scriptSrc = POLICY.split(';')
    .map((directive) => directive.trim().split(/\s+/))
    .find(([name]) => name === 'script-src')
  expect(scriptSrc?.filter((source) => source.startsWith("'unsafe-"))).toEqual([])
})

test('a blocked inline script is reported (the listener works)', async ({ page }) => {
  await serveBuild(page)
  await page.goto('/')
  await settled(page)

  await page.evaluate(() => {
    const inline = document.createElement('script')
    inline.textContent = 'window.cspProbe = 1'
    document.body.append(inline)
  })

  await expect.poll(() => violations(page)).toHaveLength(1)
  expect((await violations(page))[0]).toContain('script-src-elem blocked inline')
})

for (const entry of ROUTE_TABLE) {
  test(`${entry.path} runs at ${entry.sample} without a policy violation`, async ({ page }) => {
    await serveBuild(page)

    await page.goto(entry.sample)
    await settled(page)

    await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0)
    await expect(page.locator('.error-banner')).toHaveCount(0)
    expect(await violations(page)).toEqual([])
  })
}

test('AG Grid renders a result row without a policy violation', async ({ page }) => {
  await serveBuild(page, true)

  await page.goto('/search?status=RUNNING')

  await expect(page.locator('.ag-row').filter({ hasText: 'order-42' })).toBeVisible()
  expect(await violations(page)).toEqual([])
  await scanA11y(page, 'search results on the production build under the nginx policy')
})

test('bpmn-js draws a diagram without a policy violation', async ({ page }) => {
  await serveBuild(page, true)

  await page.goto('/inspect/eng1/inst-1')

  await expect(page.locator('.djs-container [data-element-id="charge"]').first()).toBeVisible()
  await expect(page.locator('.bjs-powered-by')).toBeVisible()
  expect(await violations(page)).toEqual([])
})

test('the CodeMirror source editor opens without a policy violation', async ({ page }) => {
  await serveBuild(page, true)

  await page.goto('/inspect/eng1/inst-1?tab=variables')
  await page.getByRole('button', { name: 'edit payload' }).click()
  await page
    .getByRole('group', { name: 'editor mode' })
    .getByRole('button', { name: 'Source' })
    .click()

  await expect(page.locator('.cm-editor .cm-content')).toContainText('orderId')
  expect(await violations(page)).toEqual([])
})
