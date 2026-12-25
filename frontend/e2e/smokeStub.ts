// The stubbed BFF of the route smoke (e2e/route-smoke.spec.ts), as a helper other specs can use:
// /api/me is an ADMIN with both fleet grants, /api/meta has no ticket template, every other call
// answers [] unless e2e/route-smoke-stubs.json has a body for its pathname.
import { existsSync, readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

export const ADMIN = {
  username: 'ada',
  role: 'ADMIN',
  engineRoles: { eng1: 'ADMIN' },
  registryAdmin: true,
  accessAdmin: true,
  breakGlass: false,
}

/** Pathname pattern (a regular expression, matched against the whole pathname) → JSON body. */
const STUBS_FILE = new URL('./route-smoke-stubs.json', import.meta.url)
const STUBS: [RegExp, unknown][] = existsSync(STUBS_FILE)
  ? Object.entries(JSON.parse(readFileSync(STUBS_FILE, 'utf8')) as Record<string, unknown>).map(
      ([pattern, body]) => [new RegExp(`^(?:${pattern})$`), body],
    )
  : []

function stubBody(pathname: string): unknown {
  const stub = STUBS.find(([pattern]) => pattern.test(pathname))
  if (stub) return stub[1]
  if (pathname === '/api/me') return ADMIN
  if (pathname === '/api/meta') return { ticketUrlTemplate: null }
  return []
}

export async function stubBff(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      await route.fulfill({ json: stubBody(new URL(route.request().url()).pathname) })
    },
  )
}
