// P-38 (#921): scripts/check-e2e-a11y-coverage.mjs counts ROUTES, not spec files. A route in
// src/main.tsx without a line in src/routing/routeTable.ts fails the build and names the path;
// so does a table line whose route is gone, and a missing route-smoke spec. The guard runs for
// real (execFileSync) against a fixture root, then against this tree.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import type { MeDto } from '../api/me'
import { navEntries } from '../shell/navModel'
import { ROUTE_TABLE } from './routeTable'

// vitest runs from frontend/ (same as rawTableGuard.test.ts).
const SCRIPT = 'scripts/check-e2e-a11y-coverage.mjs'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface Fixture {
  /** `path:` values of the fixture main.tsx. */
  routes: string[]
  /** Lines of the fixture ROUTE_TABLE array. */
  table: string[]
  /** Whether e2e/route-smoke.spec.ts exists (default true). */
  smoke?: boolean
}

function fixtureRoot({ routes, table, smoke = true }: Fixture): string {
  const root = mkdtempSync(`${tmpdir()}/route-guard-`)
  roots.push(root)
  const files: Record<string, string> = {
    'src/main.tsx': [
      'const pages = [',
      ...routes.map((p) => `  { path: '${p}', element: lazyRoute(<Page />) },`),
      "  // { path: 'commented-out', element: null },",
      ']',
    ].join('\n'),
    'src/routing/routeTable.ts': ['export const ROUTE_TABLE = [', ...table, ']'].join('\n'),
    'e2e/other.spec.ts': "await scanA11y(page, 'other')",
    ...(smoke ? { 'e2e/route-smoke.spec.ts': "await scanA11y(page, 'smoke')" } : {}),
  }
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(`${root}/${file.slice(0, file.lastIndexOf('/'))}`, { recursive: true })
    writeFileSync(`${root}/${file}`, content + '\n')
  }
  return root
}

interface Run {
  status: number
  output: string
}

function runGuard(root?: string): Run {
  try {
    const stdout = execFileSync('node', root === undefined ? [SCRIPT] : [SCRIPT, root], {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    return { status: 0, output: stdout }
  } catch (error) {
    const failed = error as { status: number; stdout: string; stderr: string }
    return { status: failed.status, output: failed.stdout + failed.stderr }
  }
}

const INDEX = "  { path: '/', sample: '/' },"
const JOBS = "  { path: 'jobs', sample: '/jobs' },"
const DETAIL = "  { path: 'jobs/:id', sample: '/jobs/7' },"

describe('route coverage guard', () => {
  it('passes when every route has a table line', () => {
    const run = runGuard(
      fixtureRoot({ routes: ['jobs', 'jobs/:id'], table: [INDEX, JOBS, DETAIL] }),
    )

    expect(run.output).toContain('3 route(s) in the route table')
    expect(run.status).toBe(0)
  })

  it('fails and names a route of main.tsx that has no table line', () => {
    const run = runGuard(fixtureRoot({ routes: ['jobs', 'jobs/:id'], table: [INDEX, JOBS] }))

    expect(run.status).toBe(1)
    expect(run.output).toMatch(/no line in src\/routing\/routeTable\.ts[^\n]*\n {2}jobs\/:id\n/)
  })

  it('fails when the index route has no table line', () => {
    const run = runGuard(fixtureRoot({ routes: ['jobs'], table: [JOBS] }))

    expect(run.status).toBe(1)
    expect(run.output).toMatch(/no line in src\/routing\/routeTable\.ts[^\n]*\n {2}\/\n/)
  })

  it('fails and names a stale table line whose route is gone', () => {
    const run = runGuard(fixtureRoot({ routes: ['jobs'], table: [INDEX, JOBS, DETAIL] }))

    expect(run.status).toBe(1)
    expect(run.output).toMatch(/no route in src\/main\.tsx[^\n]*\n {2}jobs\/:id\n/)
  })

  it('fails when a path is listed twice', () => {
    const run = runGuard(fixtureRoot({ routes: ['jobs'], table: [INDEX, JOBS, JOBS] }))

    expect(run.status).toBe(1)
    expect(run.output).toMatch(/listed twice[^\n]*\n {2}jobs\n/)
  })

  it('ignores a commented-out route and the * catch-all', () => {
    const run = runGuard(fixtureRoot({ routes: ['jobs', '*'], table: [INDEX, JOBS] }))

    expect(run.output).toContain('2 route(s) in the route table')
    expect(run.status).toBe(0)
  })

  it('fails when the route smoke spec is missing', () => {
    const run = runGuard(fixtureRoot({ routes: ['jobs'], table: [INDEX, JOBS], smoke: false }))

    expect(run.status).toBe(1)
    expect(run.output).toContain('e2e/route-smoke.spec.ts is missing')
  })

  it('counts and prints a known axe violation, and still passes', () => {
    const known =
      "  { path: 'jobs', sample: '/jobs', knownViolation: { dark: 'color-contrast, #1' } },"
    const run = runGuard(fixtureRoot({ routes: ['jobs'], table: [INDEX, known] }))

    expect(run.output).toContain("known axe violation: jobs — dark: 'color-contrast, #1'")
    expect(run.output).toContain('1 with a known axe violation')
    expect(run.status).toBe(0)
  })

  it('still fails a spec file that never calls scanA11y()', () => {
    const root = fixtureRoot({ routes: ['jobs'], table: [INDEX, JOBS] })
    writeFileSync(`${root}/e2e/blind.spec.ts`, "test('x', () => {})\n")

    const run = runGuard(root)

    expect(run.status).toBe(1)
    expect(run.output).toMatch(/must call scanA11y\(\)[^\n]*\n {2}e2e\/blind\.spec\.ts\n/)
  })
})

describe('the real tree', () => {
  it('passes the guard', () => {
    const run = runGuard()

    expect(run.output).toContain('e2e a11y coverage guard OK')
    expect(run.status).toBe(0)
  })

  it('has a sample for every main navigation entry of a user with every grant', () => {
    const everyGrant: MeDto = {
      username: 'ada',
      role: 'ADMIN',
      engineRoles: { eng1: 'ADMIN' },
      registryAdmin: true,
      accessAdmin: true,
      breakGlass: false,
    }
    const samples = ROUTE_TABLE.map((entry) => entry.sample)

    const targets = navEntries(everyGrant).map((entry) => entry.to)

    expect(targets.length).toBeGreaterThanOrEqual(12)
    expect(samples).toEqual(expect.arrayContaining(targets))
  })

  it('opens every route at a concrete URL of that route', () => {
    for (const { path, sample } of ROUTE_TABLE) {
      const shape = new RegExp(
        `^/${path.replace(/^\//, '').replace(/:[A-Za-z]+/g, '(?!:)[^/*]+')}$`,
      )
      expect(sample, `sample of ${path}`).toMatch(shape)
    }
  })
})
