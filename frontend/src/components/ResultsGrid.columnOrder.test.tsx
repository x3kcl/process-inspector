// @vitest-environment jsdom
// P-42b (#954): the default column order puts what explains a failure next to the Open link:
// status, definition, where it stands or why it failed, and when. Engine and the ids follow.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { EngineDto, ProcessInstanceRow, SearchResponse } from '../api/model'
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
})

afterEach(cleanup)

const row: ProcessInstanceRow = {
  compositeId: 'engine-a:pi-1',
  engineId: 'engine-a',
  engineName: 'Engine A',
  processInstanceId: 'pi-1',
  businessKey: 'ORDER-77',
  status: 'FAILED',
  startTime: '2026-07-09T10:00:00Z',
}

const response: SearchResponse = {
  rows: [row],
  perEngine: { 'engine-a': { ok: true, total: 1 } },
}

const enginesById = new Map<string, EngineDto>([
  ['engine-a', { id: 'engine-a', name: 'Engine A', environment: 'TEST' }],
])

it('orders the columns: open, status, definition, activity or error, failure time, engine, ids, start', async () => {
  const { container } = render(
    <MemoryRouter>
      <ResultsGrid response={response} enginesById={enginesById} onOpenDetails={vi.fn()} />
    </MemoryRouter>,
  )
  await waitFor(() => screen.getByText('ORDER-77'))

  const colIds = [...container.querySelectorAll('.ag-header-cell[col-id]')]
    .sort(
      (a, b) => Number(a.getAttribute('aria-colindex')) - Number(b.getAttribute('aria-colindex')),
    )
    .map((cell) => cell.getAttribute('col-id'))
    // AG Grid's own checkbox column is not one of ours.
    .filter((id) => id !== 'ag-Grid-SelectionColumn')

  expect(colIds).toEqual([
    'open',
    'status',
    'definition',
    'currentActivityOrError',
    'failureTime',
    'engineName',
    'protected',
    'processInstanceId',
    'businessKey',
    'startTime',
  ])
})
