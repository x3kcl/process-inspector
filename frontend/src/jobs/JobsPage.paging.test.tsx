// @vitest-environment jsdom
// #980: pages of the Jobs list across engines. The order is the server's (due date); the page says
// how many of the jobs it shows and keeps the lower-bound badge until every engine is read.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string, init?: Init) =>
        path === '/api/jobs'
          ? get(path, init)
          : Promise.resolve({ data: [], error: undefined, response: { status: 200 } }),
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

function row(jobId: string, dueDate: string) {
  return { engineId: 'engine-a', jobId, processInstanceId: `pi-${jobId}`, dueDate }
}

function ok(page: Record<string, unknown>) {
  return {
    data: { lane: 'TIMER', cappedEngines: [], filterIgnoredEngines: [], ...page },
    error: undefined,
    response: { status: 200 },
  }
}

const FIRST = ok({
  rows: [row('job-9', '2026-12-27T01:00:00Z'), row('job-2', '2026-12-27T02:00:00Z')],
  cappedEngines: ['engine-a', 'engine-b'],
  positions: [
    { engineId: 'engine-a', read: 2, total: 3 },
    { engineId: 'engine-b', read: 0, total: 1 },
  ],
  nextCursor: 'cursor-2',
})
const LAST = ok({
  // job-2 again: it moved while the list was open. It is one job, so it is one row.
  rows: [
    row('job-2', '2026-12-27T02:00:00Z'),
    row('job-1', '2026-12-27T03:00:00Z'),
    row('job-5', '2026-12-27T04:00:00Z'),
  ],
  positions: [
    { engineId: 'engine-a', read: 3, total: 3 },
    { engineId: 'engine-b', read: 1, total: 1 },
  ],
})

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function open(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <JobsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function queries(): unknown[] {
  return get.mock.calls.map(([, init]) => init?.params?.query)
}

/** The job ids in body order. */
function jobs(): string[] {
  const body = screen.getAllByRole('rowgroup')[1]
  return within(body)
    .getAllByRole('row')
    .map((line) => within(line).getAllByRole('cell')[1].textContent)
}

function text(): string {
  return document.body.textContent
}

describe('JobsPage paging', () => {
  it('says how many of the jobs it shows and adds the next page below, each job once', async () => {
    get.mockResolvedValueOnce(FIRST).mockResolvedValueOnce(LAST)
    await open('/jobs?lane=timer')
    expect(jobs()).toEqual(['job-9', 'job-2'])
    expect(text()).toContain('Showing 2 of 4 jobs.')
    expect(screen.getByRole('status').textContent).toBe(
      'Lower bound. Capped or unread engines: engine-a, engine-b',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Load more jobs' }))
    await advance(0)

    expect(queries()).toEqual([{ lane: 'timer' }, { lane: 'timer', cursor: 'cursor-2' }])
    expect(jobs()).toEqual(['job-9', 'job-2', 'job-1', 'job-5'])
    expect(text()).toContain('Showing 4 of 4 jobs.')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load more jobs' })).toBeNull()
  })

  it('names jobs read and jobs shown apart while the age filter is on', async () => {
    get.mockResolvedValue(FIRST)
    await open('/jobs?lane=timer&older=15')
    expect(text()).toContain('Checked 2 of 4 jobs, 2 of them match the age filter.')
  })

  it('keeps the list and says why when the next page fails', async () => {
    get.mockResolvedValueOnce(FIRST).mockResolvedValueOnce({
      data: undefined,
      error: { detail: 'cursor-expired — start over' },
      response: { status: 400 },
    })
    await open('/jobs?lane=timer')
    fireEvent.click(screen.getByRole('button', { name: 'Load more jobs' }))
    await advance(0)
    expect(screen.getByRole('alert').textContent).toContain('cursor-expired — start over')
    expect(jobs()).toEqual(['job-9', 'job-2'])
  })

  it('starts at the first page again when a filter changes', async () => {
    get
      .mockResolvedValueOnce(FIRST)
      .mockResolvedValueOnce(LAST)
      .mockResolvedValue(ok({ rows: [], positions: [] }))
    await open('/jobs?lane=timer')
    fireEvent.click(screen.getByRole('button', { name: 'Load more jobs' }))
    await advance(0)
    fireEvent.change(screen.getByRole('combobox', { name: 'Lane' }), {
      target: { value: 'suspended' },
    })
    await advance(0)
    expect(queries()[2]).toEqual({ lane: 'suspended' })
    expect(screen.getByRole('cell', { name: 'No jobs in this lane match.' })).toBeTruthy()
  })
})
