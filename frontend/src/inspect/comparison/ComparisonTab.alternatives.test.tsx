// @vitest-environment jsdom
// #936 (P-48): the Compare tab. Its "no completed sibling" pane offers the same two searches as
// the banner, and the header names the subject by its real status instead of a fixed "(failed)"
// (the tab is reachable on an ACTIVE instance too).
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NearestSiblingResponse, SiblingDiffResponse } from '../../api/model'
import { encodeSearch } from '../../search/urlState'

let nearest: NearestSiblingResponse | undefined
let diff: SiblingDiffResponse | undefined
vi.mock('../useInstanceQueries', () => ({
  useNearestSibling: () => ({ data: nearest, isPending: false, isError: false, error: undefined }),
  useSiblingDiff: () => ({
    data: diff,
    isPending: diff === undefined,
    isError: false,
    error: undefined,
  }),
}))

import ComparisonTab from './ComparisonTab'

afterEach(() => {
  cleanup()
  nearest = undefined
  diff = undefined
})

function renderTab(subjectStatus?: string) {
  // Spread, so the test compiles before the prop exists.
  const props = { engineId: 'engine-a', instanceId: 'subject-1', subjectStatus }
  render(
    <MemoryRouter initialEntries={['/inspect']}>
      <ComparisonTab {...props} />
    </MemoryRouter>,
  )
}

const searchHref = (status: 'COMPLETED' | 'ACTIVE') =>
  `/search?${encodeSearch({
    engineIds: ['engine-a'],
    processDefinitionKey: 'orderFlow',
    statuses: [status],
  }).toString()}`

const DIFF: SiblingDiffResponse = {
  sameDefinition: true,
  subject: { processInstanceId: 'subject-1', startTime: '2026-07-07T08:00:00Z', ended: false },
  sibling: { processInstanceId: 'good-1', endTime: '2026-07-07T07:00:00Z' },
  variables: [],
  timings: [],
}
const subjectRole = () => document.querySelector('.compare-header .compare-role')?.textContent

describe('ComparisonTab — other runs when no completed sibling exists (#936)', () => {
  it('the empty pane keeps its sentence and links two searches', () => {
    nearest = { found: false, processDefinitionKey: 'orderFlow', candidatesScanned: 0 }
    renderTab('FAILED')

    expect(screen.getByText(/No completed instance of this definition version/)).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Completed runs of any version' }).getAttribute('href'),
    ).toBe(searchHref('COMPLETED'))
    expect(
      screen.getByRole('link', { name: 'Active runs of this definition' }).getAttribute('href'),
    ).toBe(searchHref('ACTIVE'))
  })

  it('without a definition key there is nothing to search for: no links', () => {
    nearest = { found: false, candidatesScanned: 0 }
    renderTab('FAILED')

    expect(screen.getByText(/No completed instance of this definition version/)).toBeTruthy()
    expect(screen.queryAllByRole('link')).toEqual([])
  })
})

describe('ComparisonTab — the header names the subject by its real status (#936)', () => {
  it.each([
    ['ACTIVE', '▲ This run (active)'],
    ['RETRYING', '▲ This run (retrying)'],
    ['FAILED', '▲ This run (failed)'],
    [undefined, '▲ This run'],
  ])('status %s reads "%s"', (status, expected) => {
    nearest = { found: true, sibling: { processInstanceId: 'good-1' } }
    diff = DIFF
    renderTab(status)

    expect(subjectRole()).toBe(expected)
  })
})
