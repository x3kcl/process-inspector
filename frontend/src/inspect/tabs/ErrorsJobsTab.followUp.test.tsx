// @vitest-environment jsdom
// #850 (P-13a): after a retry the Errors & Jobs tab says what happened next. It re-reads the
// job lanes and the vitals every 5 s on its own, shows "job failed again <time>" or "step
// completed", and stops reading once it knows, or after 2 minutes. Real useInstanceAction and
// QueryClient; only the HTTP client and the two reads are stubbed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstanceJobs } from '../../api/model'

type Phase = 'dead' | 'executable' | 'dead-again' | 'gone'

const state = vi.hoisted((): { phase: Phase; jobReads: number } => ({ phase: 'dead', jobReads: 0 }))

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>()
  const post = vi.fn(() => {
    state.phase = 'executable'
    return Promise.resolve({
      data: { deltaStatement: 'Job job-1 moved to the executable queue' },
      error: undefined,
      response: { status: 200 },
    })
  })
  return { ...original, api: { ...original.api, POST: post } }
})
vi.mock('../../api/queries', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/queries')>()
  const job = { id: 'job-1', elementId: 'callBilling', exceptionMessage: 'boom' }
  return {
    ...original,
    fetchInstanceJobs: (): Promise<InstanceJobs> => {
      state.jobReads += 1
      const dead = state.phase === 'dead' || state.phase === 'dead-again'
      return Promise.resolve({
        deadLetter: dead ? [job] : [],
        executable: state.phase === 'executable' ? [job] : [],
        timer: [],
        suspended: [],
      })
    },
    fetchInstanceVitals: () =>
      Promise.resolve({
        engineId: 'engine-a',
        processInstanceId: 'pi-1',
        whyStuck:
          state.phase === 'dead-again'
            ? { failureTime: '2026-12-25T10:45:48.000Z' }
            : state.phase === 'dead'
              ? { failureTime: '2026-12-25T10:00:00.000Z' }
              : undefined,
      }),
  }
})
vi.mock('../../api/useEngines', () => ({
  useEngines: () => ({ data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }] }),
}))
vi.mock('../../api/me', () => ({
  useMe: () => ({ data: { role: 'ADMIN' } }),
  roleOn: () => 'ADMIN',
}))

import ErrorsJobsTab from './ErrorsJobsTab'

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function statusText(): string {
  return screen.queryByRole('status')?.textContent ?? ''
}

async function retryAt104537() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ErrorsJobsTab engineId="engine-a" instanceId="pi-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(100)
  vi.setSystemTime(new Date('2026-12-25T10:45:37.000Z'))
  fireEvent.click(screen.getByRole('button', { name: /^Retry/ }))
  await advance(1000)
}

beforeEach(() => {
  state.phase = 'dead'
  state.jobReads = 0
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-25T10:45:00.000Z'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ErrorsJobsTab — retry follow-up (#850)', () => {
  it('says the job failed again once a later read shows it dead-lettered, then stops reading', async () => {
    await retryAt104537()
    expect(statusText()).toContain('Retry sent')
    expect(statusText()).not.toContain('failed again')

    state.phase = 'dead-again'
    await advance(5000)

    expect(statusText()).toContain('job failed again')
    expect(
      screen.queryByRole('status')?.querySelector('time[datetime="2026-12-25T10:45:48.000Z"]'),
    ).not.toBeNull()
    const readsWhenKnown = state.jobReads
    await advance(30_000)
    expect(state.jobReads).toBe(readsWhenKnown)
  })

  it('says step completed once the job is in no lane any more', async () => {
    await retryAt104537()

    state.phase = 'gone'
    await advance(5000)

    expect(statusText()).toContain('step completed')
    expect(statusText()).not.toContain('failed again')
  })

  it('keeps reading every 5 s while the job waits, and gives up after 2 minutes', async () => {
    await retryAt104537()
    const readsAfterRetry = state.jobReads

    await advance(10_000)
    expect(state.jobReads).toBe(readsAfterRetry + 2)

    await advance(120_000)
    const readsAtGiveUp = state.jobReads
    await advance(30_000)
    expect(state.jobReads).toBe(readsAtGiveUp)
    expect(statusText()).not.toContain('step completed')
  })
})
