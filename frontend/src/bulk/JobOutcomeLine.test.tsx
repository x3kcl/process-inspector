// @vitest-environment jsdom
// #994: the result of a bulk job shows where the job was started — one line that follows the job.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpsDrawerProvider, useOpsDrawer } from '../ops/drawerState'
import { JobOutcomeLine } from './JobOutcomeLine'

const get = vi.fn()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (...args: unknown[]) => get(...args) as unknown } }
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

const RUNNING = {
  id: 'job-1',
  verb: 'retry-job',
  state: 'RUNNING',
  submittedAt: '2026-12-26T10:00:00Z',
  totalItems: 15,
  tallies: { ok: 3, pending: 10, dispatched: 1, skipped_protected: 1 },
}
const done = (verb: string, tallies: Record<string, number>, state = 'COMPLETED') => ({
  ...RUNNING,
  verb,
  state,
  tallies,
  totalItems: Object.values(tallies).reduce((a, b) => a + b, 0),
})

/** Answers in order; the last one repeats. */
function show(...answers: object[]) {
  let calls = 0
  get.mockImplementation(() => {
    const data = answers[Math.min(calls, answers.length - 1)]
    calls += 1
    return Promise.resolve({ data, error: undefined, response: { status: 200 } })
  })
  const onDismiss = vi.fn()
  const Focused = () => <output>{useOpsDrawer().focusJobId}</output>
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <OpsDrawerProvider>
          <JobOutcomeLine jobId="job-1" stateHref="/search?x=1" onDismiss={onDismiss} />
          <Focused />
        </OpsDrawerProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
  return onDismiss
}
const line = () => document.querySelector('[data-testid="job-outcome-line"]')?.textContent ?? ''

describe('JobOutcomeLine (#994)', () => {
  it('counts the settled items while the job runs, then says what happened to each', async () => {
    show(RUNNING, done('retry-job', { ok: 14, skipped_protected: 1 }))

    await waitFor(() => {
      expect(line()).toContain('Running: 4 of 15 done')
    })
    await waitFor(
      () => {
        expect(line()).toContain('Finished: 14 re-queued, 1 skipped: protected, 0 failed.')
      },
      { timeout: 4000 },
    )
  })

  it('says that re-queued is not repaired and links the current state', async () => {
    show(done('retry-job', { ok: 14 }))

    await waitFor(() => {
      expect(line()).toContain(
        'Re-queued is not yet repaired: the step runs again and can fail again.',
      )
    })
    expect(screen.getByRole('link', { name: 'See the current state' }).getAttribute('href')).toBe(
      '/search?x=1',
    )
  })

  it('a delete reports deleted, skipped, failed and unknown, without the retry sentence', async () => {
    show(
      done('delete-case-history', {
        ok: 3,
        skipped: 2,
        skipped_protected: 1,
        failed: 4,
        unknown: 1,
      }),
    )

    await waitFor(() => {
      expect(line()).toContain(
        'Finished: 3 deleted, 2 skipped, 1 skipped: protected, 4 failed, 1 unknown.',
      )
    })
    expect(line()).not.toContain('Re-queued')
    expect(screen.queryByRole('link', { name: 'See the current state' })).toBeNull()
  })

  it.each([
    ['CANCELLED', 'Stopped: 1 deleted, 0 failed, 6 not run.'],
    ['INTERRUPTED', 'Interrupted: 1 deleted, 0 failed, 6 not run.'],
  ])('a %s job does not read as finished', async (state, text) => {
    show(done('delete-history', { ok: 1, not_run: 6 }, state))
    await waitFor(() => {
      expect(line()).toContain(text)
    })
  })

  it('links to the rows in the Ops log and opens the job itself', async () => {
    show(done('delete-history', { ok: 1 }))
    const log = await screen.findByRole('link', { name: 'Ops log' })
    expect(log.getAttribute('href')).toBe(
      '/audit?action=delete-history&since=2026-12-26T10%3A00%3A00Z',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Show each case' }))
    expect(screen.getAllByRole('status').some((node) => node.textContent === 'job-1')).toBe(true)
  })

  it('stays until it is dismissed', async () => {
    const onDismiss = show(done('delete-history', { ok: 1 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('a job that cannot be read says so instead of staying silent', async () => {
    show(RUNNING)
    cleanup()
    get.mockImplementation(() =>
      Promise.resolve({ data: undefined, error: {}, response: { status: 503 } }),
    )
    render(
      <MemoryRouter>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <OpsDrawerProvider>
            <JobOutcomeLine jobId="job-1" onDismiss={vi.fn()} />
          </OpsDrawerProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )
    await waitFor(() => {
      expect(line()).toContain('The job was accepted, but its state cannot be read now.')
    })
  })
})
