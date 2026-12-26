// @vitest-environment jsdom
// #891: the activity column is filled from one capped task query, so an empty cell is "not read",
// not "nothing open". The column header says so.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { SearchResponse } from '../api/model'
import { ResultsGrid } from './ResultsGrid'

beforeAll(() => {
  // jsdom ships no ResizeObserver; AG Grid needs one to size the viewport.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  // jsdom has no layout: AG Grid positions the tooltip against its offset parent.
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body)
})

afterEach(cleanup)

const response: SearchResponse = {
  rows: [
    {
      compositeId: 'engine-a:pi-1',
      engineId: 'engine-a',
      processInstanceId: 'pi-1',
      businessKey: 'ORDER-77',
      status: 'ACTIVE',
    },
  ],
  perEngine: { 'engine-a': { ok: true, fetched: 1, total: 1 } },
}

it('says on the activity column header what an empty cell means', async () => {
  const { container } = render(
    <MemoryRouter>
      <ResultsGrid response={response} enginesById={new Map()} onOpenDetails={vi.fn()} />
    </MemoryRouter>,
  )
  await waitFor(() => screen.getByText('ORDER-77'))
  const header = container.querySelector('.ag-header-cell[col-id="currentActivityOrError"]')
  expect(header).not.toBeNull()

  fireEvent.mouseEnter(header as Element)

  await waitFor(() => {
    expect(document.querySelector('.ag-tooltip')?.textContent ?? '').toContain(
      'An empty cell means no task was read, not that none is open',
    )
  })
})
