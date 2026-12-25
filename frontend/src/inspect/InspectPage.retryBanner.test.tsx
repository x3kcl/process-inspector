// @vitest-environment jsdom
// #873: the "why stuck" banner on the instance page carries the retry control whenever the
// vitals report dead-letter jobs, and its "open the lane" command selects the Errors & Jobs
// tab. The control itself is pinned in RetryFailedJob.test.tsx; this is the page wiring.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceDetail, InstanceJobs } from '../api/model'

vi.mock('../api/useEngines', () => ({
  useEngines: () => ({
    data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }],
    isPending: false,
    isSuccess: true,
  }),
}))

let vitalsData: InstanceDetail
vi.mock('./useInstanceQueries', async () => {
  const actual =
    await vi.importActual<typeof import('./useInstanceQueries')>('./useInstanceQueries')
  return {
    ...actual,
    useInstanceVitals: () => ({ data: vitalsData, isPending: false, isError: false, error: null }),
    useInstanceDiagram: () => ({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error('not needed for this test'),
    }),
  }
})

import { InspectPage } from './InspectPage'

afterEach(cleanup)

const TWO_DEAD_LETTER: InstanceJobs = {
  deadLetter: [
    { id: 'job-1', elementId: 'callBilling', exceptionMessage: 'boom' },
    { id: 'job-2', elementId: 'sendMail', exceptionMessage: 'bang' },
  ],
  executable: [],
  timer: [],
  suspended: [],
}

function renderPage() {
  // No query fetches (as in InspectPage.test.tsx); the job lanes are already in the cache,
  // under the key the Errors & Jobs tab uses — the banner must read that same entry.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  client.setQueryData(['instance', 'engine-a', 'pi-1', 'jobs'], TWO_DEAD_LETTER)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/inspect/engine-a/pi-1']}>
        <main>
          <Routes>
            <Route path="/inspect/:engineId/:instanceId" element={<InspectPage />} />
          </Routes>
        </main>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const BASE: InstanceDetail = {
  engineId: 'engine-a',
  processInstanceId: 'pi-1',
  startTime: '2026-07-01T10:00:00Z',
}
const jobsTab = () => screen.getByRole('tab', { name: /Errors & Jobs/ })

describe('InspectPage — the why-stuck banner offers the retry (#873)', () => {
  it('shows the control inside the banner and opens the Errors & Jobs tab from it', () => {
    vitalsData = {
      ...BASE,
      status: 'FAILED',
      whyStuck: { deadLetterJobs: 2, exceptionFirstLine: 'boom', failingActivityId: 'callBilling' },
    }
    renderPage()
    expect(jobsTab().getAttribute('aria-selected')).toBe('false')

    const banner = screen.getByRole('alert')
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry failed jobs (2)…' }))

    expect(jobsTab().getAttribute('aria-selected')).toBe('true')
    // The sibling comparison stays next to it.
    expect(within(banner).getByRole('button', { name: /Compare with a sibling/ })).toBeTruthy()
  })

  it('offers no retry while the jobs are only retrying — nothing is dead-lettered yet', () => {
    vitalsData = {
      ...BASE,
      status: 'RETRYING',
      whyStuck: { deadLetterJobs: 0, retryingJobs: 1, exceptionFirstLine: 'boom' },
    }
    renderPage()

    const banner = screen.getByRole('alert')
    expect(within(banner).queryByRole('button', { name: /Retry failed/ })).toBeNull()
    expect(within(banner).getByRole('button', { name: /Compare with a sibling/ })).toBeTruthy()
  })
})
