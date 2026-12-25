// #935 (P-44a): every route has its own browser-tab title, derived from the URL alone, so several
// open instance tabs can be told apart (WCAG 2.4.2). No payload data, no request.
import { describe, expect, it } from 'vitest'
import { ROUTE_TABLE } from '../routing/routeTable'
import { pageTitle } from './pageTitle'

const SUFFIX = ' — Process Inspector'

describe('pageTitle (#935)', () => {
  it('names the list pages like the main nav does', () => {
    expect(pageTitle('/')).toBe('Triage — Process Inspector')
    expect(pageTitle('/jobs')).toBe('Jobs — Process Inspector')
    expect(pageTitle('/audit')).toBe('Ops log — Process Inspector')
    expect(pageTitle('/tasks')).toBe('Find tasks — Process Inspector')
    expect(pageTitle('/task-browser')).toBe('Task browser — Process Inspector')
    expect(pageTitle('/search')).toBe('Search — Process Inspector')
    expect(pageTitle('/admin/remediation-demand')).toBe('Demand check — Process Inspector')
  })

  it('an instance page carries the instance id and the engine id', () => {
    expect(pageTitle('/inspect/eng1/inst-1')).toBe('inst-1 · eng1 — Process Inspector')
  })

  it('a case page carries the case id and the engine id, and differs from an instance page', () => {
    expect(pageTitle('/case/eng1/case-1')).toBe('Case case-1 · eng1 — Process Inspector')
    expect(pageTitle('/case/eng1/x')).not.toBe(pageTitle('/inspect/eng1/x'))
  })

  it('the detail pages carry their URL segments', () => {
    expect(pageTitle('/definitions/eng1/orderFlow/versions')).toBe(
      'orderFlow versions · eng1 — Process Inspector',
    )
    expect(pageTitle('/case-definitions/eng1/claimCase/versions')).toBe(
      'claimCase case versions · eng1 — Process Inspector',
    )
    expect(pageTitle('/definitions/eng1/orderFlow:3:abc')).toBe(
      'orderFlow:3:abc · eng1 — Process Inspector',
    )
    expect(pageTitle('/deployments/eng1/dep-1')).toBe('Deployment dep-1 · eng1 — Process Inspector')
    expect(pageTitle('/incidents/7')).toBe('Incident 7 — Process Inspector')
    expect(pageTitle('/admin/engines/eng1/system')).toBe('System · eng1 — Process Inspector')
  })

  it('decodes URL segments, and survives a segment that cannot be decoded', () => {
    expect(pageTitle('/inspect/eng%201/a%2Fb')).toBe('a/b · eng 1 — Process Inspector')
    expect(pageTitle('/inspect/eng1/%E0%A4%A')).toBe('%E0%A4%A · eng1 — Process Inspector')
  })

  it('ignores a trailing slash', () => {
    expect(pageTitle('/jobs/')).toBe('Jobs — Process Inspector')
  })

  it('an unknown URL is "Page not found"', () => {
    expect(pageTitle('/nope')).toBe('Page not found — Process Inspector')
    expect(pageTitle('/inspect/eng1')).toBe('Page not found — Process Inspector')
    expect(pageTitle('/jobs/extra')).toBe('Page not found — Process Inspector')
    expect(pageTitle('/definitions/eng1/orderFlow/versions/extra')).toBe(
      'Page not found — Process Inspector',
    )
  })

  it('every route of the route table gets a distinct title of its own', () => {
    const titles = ROUTE_TABLE.map((entry) => pageTitle(entry.sample))

    expect(titles.filter((title) => !title.endsWith(SUFFIX))).toEqual([])
    expect(titles.filter((title) => title === SUFFIX.trim() || title.startsWith(' '))).toEqual([])
    expect(titles.filter((title) => title.startsWith('Page not found'))).toEqual([])
    expect(new Set(titles).size).toBe(ROUTE_TABLE.length)
  })
})
