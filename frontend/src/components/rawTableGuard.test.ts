// P-30e (#869): no new hand-rolled <table>. List pages use components/DataTable; the raw
// tables that existed when the kit landed are counted per file in rawTables.ts and may only
// go down. A source scan (node environment), so it runs in the normal unit-test step.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RAW_TABLES } from './rawTables'

// vitest runs from frontend/, so 'src' is the source root (same as DepthWallNote.test.tsx).
const counts = new Map<string, number>()
for (const entry of readdirSync('src', { recursive: true })) {
  const path = entry.replaceAll('\\', '/')
  if (!path.endsWith('.tsx') || path.endsWith('.test.tsx')) continue
  if (path === 'components/DataTable.tsx') continue
  const found = readFileSync(`src/${path}`, 'utf8').match(/<table[\s>]/g)?.length ?? 0
  if (found > 0) counts.set(path, found)
}
const allowed = new Map(Object.entries(RAW_TABLES))

describe('raw <table> guard', () => {
  it('finds source files to scan', () => {
    expect(counts.size).toBeGreaterThan(0)
  })

  it('allows no raw <table> beyond the burn-down list: use components/DataTable', () => {
    const offenders = [...counts]
      .filter(([path, found]) => found > (allowed.get(path) ?? 0))
      .map(([path, found]) => `${path}: ${String(found)} > ${String(allowed.get(path) ?? 0)}`)
      .sort()
    expect(offenders).toEqual([])
  })

  it('has no stale entry: a migrated file deletes or lowers its line in rawTables.ts', () => {
    const stale = [...allowed]
      .filter(([path, listed]) => (counts.get(path) ?? 0) !== listed)
      .map(
        ([path, listed]) =>
          `${path}: listed ${String(listed)}, found ${String(counts.get(path) ?? 0)}`,
      )
      .sort()
    expect(stale).toEqual([])
  })
})
