#!/usr/bin/env node
// CI gate for R4 (TEST-STRATEGY §1: "axe accessibility checks hard-fail"). Two checks:
//  1. scanA11y() is an explicit per-spec call (e2e/a11y.ts), not an autouse fixture, so nothing
//     stops a new spec from shipping with zero axe coverage: every e2e/*.spec.ts and
//     e2e-real/*.spec.ts file must call scanA11y().
//  2. Routes, not files (#921): every `path:` in src/main.tsx (plus the index route '/') has a
//     line in src/routing/routeTable.ts and the other way round, and e2e/route-smoke.spec.ts,
//     which opens and scans every table line in both themes, exists.
// Usage: node scripts/check-e2e-a11y-coverage.mjs [root]   (root defaults to frontend/; the
// argument is for the guard's own test, src/routing/routeCoverageGuard.test.ts).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('..', import.meta.url))
const SMOKE = 'e2e/route-smoke.spec.ts'
const failures = []

// e2e/ = hermetic (page.route) specs; e2e-real/ = the real-stack nightly smoke (#466).
const specs = ['e2e', 'e2e-real']
  .filter((dir) => existsSync(join(ROOT, dir)))
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir))
      .filter((f) => f.endsWith('.spec.ts'))
      .map((f) => `${dir}/${f}`),
  )
const missing = specs.filter((f) => !readFileSync(join(ROOT, f), 'utf8').includes('scanA11y('))
if (missing.length > 0) {
  failures.push(
    'Every e2e/*.spec.ts and e2e-real/*.spec.ts file must call scanA11y() at least once:',
    ...missing.map((file) => `  ${file}`),
  )
}

/** Every `path: '…'` literal of a source file, comments stripped; the '*' catch-all is no page. */
function paths(file) {
  const source = readFileSync(join(ROOT, file), 'utf8').replace(/\/\/.*$/gm, '')
  return [...source.matchAll(/\bpath:\s*['"`]([^'"`]+)['"`]/g)]
    .map((m) => m[1])
    .filter((p) => p !== '*')
}

const routes = ['/', ...paths('src/main.tsx')]
const table = paths('src/routing/routeTable.ts')
const untested = routes.filter((p) => !table.includes(p))
const stale = table.filter((p) => !routes.includes(p))
const twice = table.filter((p, i) => table.indexOf(p) !== i)
if (untested.length > 0) {
  failures.push(
    'Routes in src/main.tsx with no line in src/routing/routeTable.ts (add { path, sample }):',
    ...untested.map((p) => `  ${p}`),
  )
}
if (stale.length > 0) {
  failures.push(
    'Lines in src/routing/routeTable.ts with no route in src/main.tsx (remove them):',
    ...stale.map((p) => `  ${p}`),
  )
}
if (twice.length > 0) {
  failures.push('Paths listed twice in src/routing/routeTable.ts:', ...twice.map((p) => `  ${p}`))
}
if (!existsSync(join(ROOT, SMOKE))) {
  failures.push(`${SMOKE} is missing: it is the spec that opens and scans every route table line.`)
}

// Known violations stay visible on every run: the list may only shrink.
const tableSource = readFileSync(join(ROOT, 'src/routing/routeTable.ts'), 'utf8').replace(
  /\/\/.*$/gm,
  '',
)
const known = [
  ...tableSource.matchAll(
    /\{[^{}]*?\bpath:\s*['"`]([^'"`]+)['"`][^{}]*?\bknownViolation:\s*\{([^{}]*)\}/g,
  ),
]
for (const [, path, detail] of known) {
  console.log(`known axe violation: ${path} — ${detail.replace(/\s+/g, ' ').trim()}`)
}

if (failures.length > 0) {
  console.error('e2e a11y coverage guard FAILED (R4 — axe checks hard-fail).')
  for (const line of failures) console.error(line)
  process.exit(1)
}

console.log(
  `e2e a11y coverage guard OK - scanA11y() present in all ${specs.length} spec(s); ` +
    `${routes.length} route(s) in the route table, ${known.length} with a known axe violation.`,
)
