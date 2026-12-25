// @vitest-environment jsdom
// #873: the red "why stuck" banner carries a visible retry, so a mouse user does not have to
// find the Errors & Jobs tab first. One dead-letter job: the tier-0 retry itself, gated like
// the tab's (greyed with the reason, two-step on prod), and the tab opens so its outcome line
// shows. Several: the button only leads to the lane — it never picks a job for the operator.
// Drives the REAL useInstanceAction; only the HTTP client and the job read are stubbed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineDto, InstanceJobs, JobDto } from '../api/model'

const state = vi.hoisted(
  (): {
    post: ReturnType<typeof vi.fn>
    deadLetter: JobDto[]
    engine: EngineDto
    role: string
  } => ({
    post: vi.fn(),
    deadLetter: [],
    engine: {},
    role: 'RESPONDER',
  }),
)

vi.mock('../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../api/client')>()
  return { ...original, api: { ...original.api, POST: state.post } }
})
vi.mock('../api/queries', async (importOriginal) => {
  const original = await importOriginal<typeof import('../api/queries')>()
  return {
    ...original,
    fetchInstanceJobs: (): Promise<InstanceJobs> =>
      Promise.resolve({
        deadLetter: state.deadLetter,
        executable: [],
        timer: [],
        suspended: [],
      }),
  }
})
vi.mock('../api/useEngines', () => ({
  useEngines: () => ({ data: [state.engine] }),
}))
vi.mock('../api/me', () => ({
  useMe: () => ({ data: { role: state.role } }),
  roleOn: () => state.role,
}))

import { RetryFailedJob } from './RetryFailedJob'

const JOB_1: JobDto = { id: 'job-1', elementId: 'callBilling', exceptionMessage: 'boom' }
const JOB_2: JobDto = { id: 'job-2', elementId: 'sendMail', exceptionMessage: 'bang' }

beforeEach(() => {
  state.post.mockReset()
  state.post.mockResolvedValue({
    data: { deltaStatement: 'Job job-1 moved to the executable queue; retries reset to 3' },
    error: undefined,
    response: { status: 200 },
  })
  state.deadLetter = [JOB_1]
  state.engine = { id: 'engine-a', name: 'Engine A', environment: 'dev' }
  state.role = 'RESPONDER'
})

afterEach(cleanup)

function renderBanner() {
  const onOpenJobs = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <RetryFailedJob engineId="engine-a" instanceId="pi-1" onOpenJobs={onOpenJobs} />
    </QueryClientProvider>,
  )
  return onOpenJobs
}

const RETRY_ONE = { name: 'Retry failed job' }

describe('RetryFailedJob — the retry in the why-stuck banner (#873)', () => {
  it('retries the one dead-letter job and opens the Errors & Jobs tab', async () => {
    const onOpenJobs = renderBanner()

    fireEvent.click(await screen.findByRole('button', RETRY_ONE))

    await waitFor(() => {
      expect(state.post).toHaveBeenCalledTimes(1)
    })
    expect(state.post).toHaveBeenCalledWith(
      '/api/instances/{engineId}/{instanceId}/actions/{verb}',
      {
        params: { path: { engineId: 'engine-a', instanceId: 'pi-1', verb: 'retry-job' } },
        body: { jobId: 'job-1' },
      },
    )
    expect(onOpenJobs).toHaveBeenCalledTimes(1)
  })

  it('asks once more on a prod engine before it retries', async () => {
    state.engine = { id: 'engine-a', name: 'Engine A', environment: 'prod' }
    const onOpenJobs = renderBanner()

    fireEvent.click(await screen.findByRole('button', RETRY_ONE))
    expect(state.post).not.toHaveBeenCalled()
    expect(onOpenJobs).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Retry job job-1?' }))
    await waitFor(() => {
      expect(state.post).toHaveBeenCalledTimes(1)
    })
    expect(onOpenJobs).toHaveBeenCalledTimes(1)
  })

  it('is disabled for a VIEWER, with the reason visible', async () => {
    state.role = 'VIEWER'
    const onOpenJobs = renderBanner()

    const button = await screen.findByRole<HTMLButtonElement>('button', RETRY_ONE)
    expect(button.disabled).toBe(true)
    expect(screen.getByRole('note').textContent).toContain('Requires RESPONDER — you are VIEWER')
    fireEvent.click(button)
    expect(state.post).not.toHaveBeenCalled()
    expect(onOpenJobs).not.toHaveBeenCalled()
  })

  it('is disabled on a read-only engine, with the reason visible', async () => {
    state.engine = { id: 'engine-a', name: 'Engine A', environment: 'dev', mode: 'read-only' }
    renderBanner()

    const button = await screen.findByRole<HTMLButtonElement>('button', RETRY_ONE)
    expect(button.disabled).toBe(true)
    expect(screen.getByRole('note').textContent).toContain('Blocked: engine is read-only')
  })

  it('only leads to the lane when several jobs are dead-lettered — it never picks one', async () => {
    state.deadLetter = [JOB_1, JOB_2]
    const onOpenJobs = renderBanner()

    fireEvent.click(await screen.findByRole('button', { name: 'Retry failed jobs (2)…' }))

    expect(onOpenJobs).toHaveBeenCalledTimes(1)
    expect(state.post).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', RETRY_ONE)).toBeNull()
  })

  it('leads to the lane for a VIEWER too — looking is never gated', async () => {
    state.deadLetter = [JOB_1, JOB_2]
    state.role = 'VIEWER'
    renderBanner()

    const button = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Retry failed jobs (2)…',
    })
    expect(button.disabled).toBe(false)
  })
})
