// @vitest-environment jsdom
// #997: Flowable before 7 has no ignore-case filter for "business key contains". The search keeps
// the exact case there, and the result names those engines: "ORDER" with 0 instances must not read
// as "there is no such case". Engines that ignore case are not mentioned.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { summarizePartials } from '../search/partials'
import { PartialResultsBanner } from './PartialResultsBanner'

afterEach(cleanup)

const exact = { ok: true, fetched: 0, total: 0, businessKeyCaseSensitive: true }
const anyCase = { ok: true, fetched: 0, total: 0 }

describe('PartialResultsBanner: engines where upper and lower case count (#997)', () => {
  it('names every such engine, and only those', () => {
    const perEngine = { 'engine-a': exact, 'engine-7': anyCase, 'engine-b': exact }
    render(<PartialResultsBanner summary={summarizePartials(perEngine)} onRetry={vi.fn()} />)

    expect(screen.getByRole('status').textContent).toBe(
      'Upper and lower case count on engine-a, engine-b: “business key contains” finds only the spelling you typed there.',
    )
  })

  it('is no lower bound: the exact-case count on that engine is complete', () => {
    const perEngine = { 'engine-a': exact }
    expect(summarizePartials(perEngine).lowerBound).toBe(false)
  })

  it('says nothing when every engine ignores case', () => {
    const perEngine = { 'engine-7': anyCase }
    const { container } = render(
      <PartialResultsBanner summary={summarizePartials(perEngine)} onRetry={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
  })
})
