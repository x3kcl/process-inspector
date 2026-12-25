// @vitest-environment jsdom
// #952 (P-84): deleting a job an executor holds does not release the instance lock
// (flowable-engine #4364) — the other jobs of the instance wait until the lock expires. The
// delete confirm says so, from the job row's lockOwner / lockExpirationTime, and only then.
// Real tab, real modal; only the job read, the engine list and the role are stubbed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceJobs } from '../../api/model'

const UPSTREAM = 'https://github.com/flowable/flowable-engine/issues/4364'
const LOCK_EXPIRY = '2026-12-25T10:15:00.000Z'

const state = vi.hoisted((): { executable: object[] } => ({ executable: [] }))

vi.mock('../../api/queries', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/queries')>()
  return {
    ...original,
    fetchInstanceJobs: (): Promise<InstanceJobs> =>
      Promise.resolve({ deadLetter: [], executable: state.executable, timer: [], suspended: [] }),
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

async function openDelete(): Promise<HTMLElement> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <ErrorsJobsTab engineId="engine-a" instanceId="pi-1" />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
  return screen.findByRole('dialog')
}

afterEach(() => {
  cleanup()
})

describe('ErrorsJobsTab — the delete confirm warns about a locked job (#952)', () => {
  it('names the lock owner, the expiry as an absolute time, the wait and the upstream issue', async () => {
    state.executable = [
      { id: 'job-7', retries: 3, lockOwner: 'node-a-4711', lockExpirationTime: LOCK_EXPIRY },
    ]

    const dialog = await openDelete()

    const link = within(dialog).queryByRole('link', { name: /4364/ })
    expect(link?.getAttribute('href')).toBe(UPSTREAM)
    const warning = link?.closest('li')
    expect(warning?.className).toBe('cascade-warning')
    expect(warning?.textContent ?? '').toContain('node-a-4711')
    expect(warning?.textContent ?? '').toMatch(/other jobs of this instance wait until/i)
    // Absolute, not "in 5m": the <time> element carries the UTC instant, no relative age.
    const expiry = warning?.querySelector('time')
    expect(expiry?.getAttribute('datetime')).toBe(LOCK_EXPIRY)
    expect(expiry?.querySelector('.ts-relative')).toBeNull()
  })

  it('shows no lock line for a job nobody holds', async () => {
    state.executable = [{ id: 'job-8', retries: 3 }]

    const dialog = await openDelete()

    // The modal is the generic delete confirm for this job …
    expect(dialog.textContent).toContain('job-8')
    expect(dialog.querySelectorAll('li.cascade-warning')).toHaveLength(1)
    // … without the lock warning.
    expect(within(dialog).queryByRole('link', { name: /4364/ })).toBeNull()
    expect(dialog.textContent).not.toMatch(/wait until/i)
  })
})
