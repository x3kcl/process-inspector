// @vitest-environment jsdom
// #849 (P-12): the outcome of a tier-0 retry must stay visible. The retry moves the job out
// of the dead-letter lane, so the row that fired it unmounts while the request settles; an
// outcome tied to that row (a per-call mutate callback, an 8 s toast) is lost. This drives the
// REAL useInstanceAction and a real QueryClient: only the HTTP client and the job read are
// stubbed.
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstanceJobs } from '../../api/model'

const DELTA = 'Job job-1 moved to the executable queue; retries reset to 3'

const state = vi.hoisted((): { retried: boolean; post: unknown } => ({
  retried: false,
  post: undefined,
}))

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>()
  const post = vi.fn(() => {
    state.retried = true
    return Promise.resolve({
      data: { deltaStatement: 'Job job-1 moved to the executable queue; retries reset to 3' },
      error: undefined,
      response: { status: 200 },
    })
  })
  state.post = post
  return { ...original, api: { ...original.api, POST: post } }
})
vi.mock('../../api/queries', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/queries')>()
  const job = { id: 'job-1', elementId: 'callBilling', elementName: 'Call billing', retries: 0 }
  return {
    ...original,
    fetchInstanceJobs: (): Promise<InstanceJobs> =>
      Promise.resolve(
        state.retried
          ? { deadLetter: [], executable: [{ ...job, retries: 3 }], timer: [], suspended: [] }
          : {
              deadLetter: [{ ...job, exceptionMessage: 'boom' }],
              executable: [],
              timer: [],
              suspended: [],
            },
      ),
  }
})
vi.mock('../../api/useEngines', () => ({
  useEngines: () => ({ data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }] }),
}))
vi.mock('../../api/me', () => ({
  useMe: () => ({ data: { role: 'ADMIN' } }),
  roleOn: () => 'ADMIN',
}))

import { ToastProvider } from '../../components/toast'
import ErrorsJobsTab from './ErrorsJobsTab'

/**
 * Stands in for the rest of the instance page: useInstanceAction re-fetches every instance
 * segment and the audit trail after a verb, and those reads take longer than the job read.
 * So the lanes re-render (and the retried row unmounts) BEFORE the mutation settles.
 */
function SlowAuditTrail() {
  useQuery({
    queryKey: ['audit', 'engine-a', 'pi-1'],
    queryFn: () =>
      new Promise<never[]>((resolve) => {
        setTimeout(() => {
          resolve([])
        }, 200)
      }),
  })
  return null
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  state.retried = false
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ErrorsJobsTab — the retry outcome stays on the page (#849)', () => {
  it('still shows the delta and the audit link 9 s after the retried row left the lane', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ToastProvider>
            <SlowAuditTrail />
            <ErrorsJobsTab engineId="engine-a" instanceId="pi-1" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await advance(500)

    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }))
    await advance(9000)

    // The request went out once, for this job, and the row that fired it is gone.
    expect(state.post).toHaveBeenCalledTimes(1)
    expect(state.post).toHaveBeenCalledWith(
      '/api/instances/{engineId}/{instanceId}/actions/{verb}',
      {
        params: { path: { engineId: 'engine-a', instanceId: 'pi-1', verb: 'retry-job' } },
        body: { jobId: 'job-1' },
      },
    )
    expect(screen.queryByRole('button', { name: /^Retry/ })).toBeNull()

    const outcome = screen.queryByRole('status')
    expect(outcome?.textContent ?? '').toContain(DELTA)
    const audit = screen.queryByRole('link', { name: 'view audit' })
    expect(audit?.getAttribute('href')).toBe('/inspect/engine-a/pi-1?tab=audit')
  })
})
