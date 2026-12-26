// @vitest-environment jsdom
// #980: an engine that does not answer on a later page has no position there. Its rows stay on the
// page, so its last known position must keep counting.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

const get = vi.fn<() => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string) =>
        path === '/api/jobs'
          ? get()
          : Promise.resolve({ data: [], error: undefined, response: { status: 200 } }),
    },
  }
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

function row(engineId: string, jobId: string) {
  return { engineId, jobId, processInstanceId: `pi-${jobId}`, dueDate: '2026-12-27T01:00:00Z' }
}

function ok(page: Record<string, unknown>) {
  return {
    data: { lane: 'TIMER', filterIgnoredEngines: [], ...page },
    error: undefined,
    response: { status: 200 },
  }
}

async function loadBothPages(url: string) {
  get
    .mockResolvedValueOnce(
      ok({
        rows: [row('engine-a', 'job-1'), row('engine-a', 'job-2')],
        cappedEngines: ['engine-a', 'engine-b'],
        positions: [
          { engineId: 'engine-a', read: 2, total: 3 },
          { engineId: 'engine-b', read: 0, total: 1 },
        ],
        nextCursor: 'cursor-2',
      }),
    )
    // engine-a is down now.
    .mockResolvedValueOnce(
      ok({
        rows: [row('engine-b', 'job-3')],
        cappedEngines: ['engine-a'],
        positions: [{ engineId: 'engine-b', read: 1, total: 1 }],
      }),
    )
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[url]}>
        <JobsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Load more jobs' }))
  await screen.findByText('job-3')
}

describe('JobsPage when an engine drops out on a later page', () => {
  it('still counts the jobs of that engine, and names it as unread', async () => {
    await loadBothPages('/jobs?lane=timer')
    expect(document.body.textContent).toContain('Showing 3 of 4 jobs.')
    expect(screen.getByRole('status').textContent).toBe(
      'Lower bound. Capped or unread engines: engine-a',
    )
  })

  it('still counts what was checked on that engine while the age filter is on', async () => {
    await loadBothPages('/jobs?lane=timer&older=15')
    expect(document.body.textContent).toContain(
      'Checked 3 of 4 jobs, 3 of them match the age filter.',
    )
  })
})
